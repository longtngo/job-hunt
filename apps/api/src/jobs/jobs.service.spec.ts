import { urlKey } from '@jh/shared';
import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import Database from 'better-sqlite3';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agreement, autoDismissAfterRefreshNote, autoDismissNote, companyKey, copy, DAY, BREAKDOWN_KEYS, DEFAULT_WEIGHTS, differ, foldRatings, newLessons, RESEARCH_TTL_DAYS, YourScoresPatch, type Status } from '@jh/shared';
import { ActivityService } from '../activity/activity.service';
import { applyRuns, resumeDrafts, resumes, chatMessages, duplicateAnswers, jobs, learnedPrefs, profile, ratingEvents, rounds, runs, searches, searchHits, searchRuns, skillMatches, statusEvents, jobPosts } from '../db/schema';
import { cardCompany, dismissedOf, historyOf, resumeStep, stoppedByFlag, type RunRow } from './jobs.service';
import { matchExamples } from './duplicates';
import { chatJobOf } from '../chat/chat.service';
import { makeFixture, rejectedBy, scoreOut, seedRule, seedRun, type Fixture, historyOverall } from './test-helpers';
import { forgetScoreInputs, noteScoreInputs, ratingRows, scorePrefs, storedPairs } from '../learning/state';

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

describe('postLine: a post\'s line aimed at applicants or AI', () => {
  const LINE = 'Please mention the word PANGOLIN when applying.';
  const SNIPPET = 'Great team. Please mention the word TAPIR when applying.';
  const PARSE = { companyName: 'Initech', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] };
  const hit = (urlKey: string, snippet: string) => {
    const at = new Date();
    const s = f.handle.db.insert(searches).values({ name: `S${Math.random()}`, queries: 'q', sites: '', cap: 10, createdAt: at, updatedAt: at }).returning().get();
    const r = f.handle.db.insert(searchRuns).values({ searchId: s.id, trigger: 'manual', state: 'done', startedAt: at }).returning().get();
    f.handle.db.insert(searchHits).values({ runId: r.id, url: 'https://a.com/j/1', urlKey, title: 't', snippet, verdict: 'added' }).run();
  };
  const read = (jobId: number, output: object) => seedRun(f, { jobId, kind: 'read', state: 'done', output });
  const keyOf = (id: number) => status(id).urlKey;

  it('is the stored line of the newest done read, and never part of the parse', () => {
    const id = mk();
    read(id, { ...PARSE, aiLine: { kind: 'word', quote: 'old' } });
    read(id, { ...PARSE, aiLine: { kind: 'ai', quote: LINE } });
    seedRun(f, { jobId: id, kind: 'read', state: 'failed' });
    hit(keyOf(id), SNIPPET);
    const d = f.svc.detail(id);
    expect(d.postLine).toEqual({ kind: 'ai', quote: LINE });
    expect(d.parse).not.toHaveProperty('aiLine');
  });

  it('falls back to the newest search hit\'s snippet with the same url_key, not another job\'s', () => {
    const [id, other] = [mk(), mk('https://a.com/j/2')];
    read(id, PARSE);
    hit(keyOf(id), 'Please mention the word OKAPI when applying.');
    hit(keyOf(id), SNIPPET);
    hit('elsewhere', 'Please mention the word GNU when applying.');
    expect(f.svc.detail(id).postLine).toEqual({ kind: 'word', quote: 'Please mention the word TAPIR when applying.' });
    expect(f.svc.detail(other).postLine).toBeNull();
  });

  it.each([['a string', 'PANGOLIN'], ['no quote', { kind: 'ai' }], ['an unknown kind', { kind: 'x', quote: LINE }], ['a number quote', { kind: 'ai', quote: 7 }]])('a stored line that is %s reads as none', (_name, aiLine) => {
    const id = mk();
    read(id, { ...PARSE, aiLine });
    expect(f.svc.detail(id).postLine).toBeNull();
    hit(keyOf(id), SNIPPET);
    expect(f.svc.detail(id).postLine?.quote).toContain('TAPIR');
  });

  it('a newest read that found no line is believed over an older read and a snippet', () => {
    const id = mk();
    read(id, { ...PARSE, aiLine: { kind: 'word', quote: LINE } });
    read(id, { ...PARSE, aiLine: null });
    hit(keyOf(id), SNIPPET);
    expect(f.svc.detail(id).postLine).toBeNull();
  });

  it('is null with no read and no hit', () => {
    expect(f.svc.detail(mk()).postLine).toBeNull();
  });
});

/** All six criteria rated `n`: the job's score is then `n`. */
const all = (n: number) => ({ skills: n, level: n, location: n, pay: n, bonus_equity: n, culture: n });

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

  it('a link with and without a trailing slash is one job, whichever comes first', () => {
    for (const [first, second] of [
      ['https://acme.bamboohr.com/careers/123/', 'https://acme.bamboohr.com/careers/123'],
      ['https://jobs.lever.co/acme/abc123def456', 'https://jobs.lever.co/acme/abc123def456/'],
    ]) {
      const [{ id }] = f.svc.create([first], false).created;
      const r = f.svc.create([second], false);
      expect(r.created, second).toEqual([]);
      expect(r.duplicates, second).toMatchObject([{ id }]);
    }
    expect(f.handle.db.select().from(jobs).all()).toHaveLength(2);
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

  it('logs one jobs-create line of counts, with no URL in it', () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const r = f.svc.create(['https://boards.greenhouse.io/a/jobs/1'], false);
      expect(r.created).toHaveLength(1);
      const lines = log.mock.calls
        .map((call) => call[0])
        .filter((o): o is Record<string, unknown> => typeof o === 'object' && o !== null && (o as { event?: unknown }).event === 'jobs-create');
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ event: 'jobs-create', created: 1, duplicates: 0, archived: 0, invalid: 0, repeated: 0, dryRun: false });
      expect(JSON.stringify(lines[0])).not.toContain('greenhouse');
    } finally {
      log.mockRestore();
    }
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

describe('create: hash-routed careers links', () => {
  it('two jobs on one hash-routed page are two jobs, and each repeat is its own duplicate', () => {
    const r = f.svc.create(['https://acme.com/careers#/job/123', 'https://acme.com/careers#/job/456'], false);
    expect(r.created).toHaveLength(2);
    expect(r.duplicates).toHaveLength(0);
    expect(r.repeatedInBatch).toHaveLength(0);
    const again = f.svc.create(['https://acme.com/careers#/job/456/'], false);
    expect(again.created).toHaveLength(0);
    expect(again.duplicates.map((d) => d.id)).toEqual([r.created[1].id]);
  });
});

describe('create: hash route with a tracking param', () => {
  it('a hash-routed job re-added with a tracking param inside the route is a duplicate', () => {
    const a = f.svc.create(['https://acme.com/careers#/job/123'], false);
    const b = f.svc.create(['https://acme.com/careers#/job/123?utm_source=linkedin'], false);
    expect(b.created).toHaveLength(0);
    expect(b.duplicates.map((d) => d.id)).toEqual([a.created[0].id]);
  });
});

describe('dismissedOf', () => {
  it('lists every dismissed job, the one stored before the list included; none when neither is set', () => {
    expect(dismissedOf({ notDuplicates: [3, 5], notDuplicateOf: 7 })).toEqual([3, 5, 7]);
    expect(dismissedOf({ notDuplicates: null, notDuplicateOf: 7 })).toEqual([7]);
    expect(dismissedOf({ notDuplicates: null, notDuplicateOf: null })).toEqual([]);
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

    it('is accepted up to ten minutes after the apply and refused after', () => {
      const a = applied();
      f.clock.t += 600_000;
      f.svc.setStatus(a, 'ingested', 'user');
      expect(status(a).status).toBe('ingested');
      const b = applied('https://b.com/j/1');
      f.clock.t += 600_001;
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

    it('is a plain move back for a job passed from the Inbox (ingested to done): the outcome is cleared', () => {
      const id = mk();
      f.svc.setStatus(id, 'ingested', 'system');
      f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' });
      f.svc.setStatus(id, 'ingested', 'user');
      expect(status(id)).toMatchObject({ status: 'ingested', outcome: null });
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
  it('leaves a stopped copy in initialized; Apply anyway lets it move', () => {
    const a = mk('https://a.com/j/1');
    const b = mk('https://b.com/j/1');
    f.handle.db.update(jobs).set({ duplicateOf: a }).where(eq(jobs.id, b)).run();
    f.svc.markIngested(b);
    expect(status(b).status).toBe('initialized');
    f.handle.db.update(jobs).set({ applyAgainAt: new Date() }).where(eq(jobs.id, b)).run();
    f.svc.markIngested(b);
    expect(status(b).status).toBe('ingested');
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

  it("reads each job's newest status event in one query for the whole sweep, not one per job (3-job fixture)", () => {
    line(true, 5);
    const ids = [scored('https://a.com/j/1', 1), scored('https://b.com/j/1', 2), scored('https://c.com/j/1', 9)];
    // newestEvent is the per-job read; the sweep must not reach it.
    const perJob = vi.spyOn(f.svc as unknown as { newestEvent: (id: number) => unknown }, 'newestEvent');
    expect(f.svc.dismissBelowLine(5)).toEqual({ moved: 2 });
    expect(perJob).not.toHaveBeenCalled();
    expect(ids.map((id) => status(id).status)).toEqual(['done', 'done', 'initialized']);
  });

  it('reads the open apply runs and the sent jobs once for the whole sweep, not once per job (B5)', () => {
    line(true, 5);
    const ids = [scored('https://a.com/j/1', 1), scored('https://b.com/j/1', 2), scored('https://c.com/j/1', 9)];
    const priv = f.svc as unknown as { openRuns: (id?: number) => unknown; sentJobs: (id?: number) => unknown };
    const open = vi.spyOn(priv, 'openRuns');
    const sent = vi.spyOn(priv, 'sentJobs');
    expect(f.svc.dismissBelowLine(5)).toEqual({ moved: 2 });
    expect(open.mock.calls.filter(([id]) => id !== undefined)).toEqual([]);
    expect(sent.mock.calls.filter(([id]) => id !== undefined)).toEqual([]);
    expect(ids.map((id) => status(id).status)).toEqual(['done', 'done', 'initialized']);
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
      return real(...args);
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

  it('list() sends the server clock, so the web can time a wake from it', () => {
    const now = f.svc.list().now;
    expect(Math.abs(Date.parse(now!) - Date.now())).toBeLessThan(1000);
  });

  it('fills Not listed for missing salary and location', () => {
    const id = mk();
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
    const j = f.svc.list().jobs[0];
    expect(j).toMatchObject({ company: 'Acme', salary: 'Not listed', salaryShort: 'Not listed', location: 'Not listed', techs: ['ts'] });
  });

  it('salary stays as posted and salaryShort is the card form', () => {
    const id = mk();
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { ...parse, salary: '$177,000.00 - $284,000.00' } });
    expect(f.svc.list().jobs[0]).toMatchObject({ salary: '$177,000.00 - $284,000.00', salaryShort: '$177K/yr - $284K/yr' });
  });

  it('salaryShort follows the Home city', () => {
    const id = mk();
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { ...parse, salary: '$180K-$220K (NYC/SF); $160K-$200K (other US)' } });
    const both = () => [f.svc.list().jobs[0].salaryShort, f.svc.detail(id).salaryShort];
    expect(both()).toEqual(['Varies by location', 'Varies by location']);
    f.handle.db.update(profile).set({ homeCity: 'Austin, TX' }).where(eq(profile.id, 1)).run();
    expect(both()).toEqual(['$160K - $200K/yr (other US)', '$160K - $200K/yr (other US)']);
  });

  it('summary: score, why, status instant, stale, progress', () => {
    const id = mk();
    f.handle.sqlite.prepare("UPDATE profile SET resume_text = 'cv' WHERE id = 1").run(); // a non-empty profile, so scores can be stale
    f.clock.t += 3.5 * 86_400_000;
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: score, profileVersion: 0 });
    seedRun(f, { jobId: id, kind: 'research', state: 'running' });
    const j = f.svc.list().jobs[0];
    expect(j).toMatchObject({ score: 7, why: 'good fit', stale: true, archived: false });
    // The instant, not a day count: only the browser knows the user's calendar day (the web counts the days).
    expect(j.statusChangedAt).toBe(new Date(f.clock.t - 3.5 * 86_400_000).toISOString());
    expect(j).not.toHaveProperty('daysInStatus');
    expect(j.progress).toEqual({ step: 3, label: 'Researching the company', phase: 'researching' });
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
    ['read', 1, 'Waiting to read the post'], ['screen', 2, 'Waiting for the quick check'], ['research', 3, 'Waiting to research the company'],
    ['score', 4, 'Waiting to score the fit'],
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

  it('a run blocked on a step that never ran points Retry at that step, not at itself (which would block again)', () => {
    const id = mk();
    f.svc.markIngested(id);
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
    seedRun(f, { jobId: id, kind: 'score', state: 'failed', errorKind: 'blocked', error: 'Research has not run yet; run it first.' });
    expect(f.svc.list().jobs[0].error).toMatchObject({ run: 'research', kind: 'blocked' });
    seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { facts: [] } });
    expect(f.svc.list().jobs[0].error).toMatchObject({ run: 'score', kind: 'blocked' });
  });

  it('a blocked run surfaces the failed step it waits on, so Retry re-runs that step', () => {
    const id = mk();
    f.svc.markIngested(id);
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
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
    expect(f.svc.list().jobs[0]).toMatchObject({ progress: { step: 4 }, error: { run: 'research' } });
  });

  it('a queued re-run hides the older failure of an ingested job', () => {
    const id = mk();
    f.svc.markIngested(id);
    seedRun(f, { jobId: id, kind: 'score', state: 'failed', errorKind: 'unknown', error: 'boom' });
    seedRun(f, { jobId: id, kind: 'score', state: 'queued' });
    expect(f.svc.list().jobs[0]).toMatchObject({ progress: { step: 4 } });
    expect(f.svc.list().jobs[0].error).toBeUndefined();
  });

  describe('research skipped by the quick check', () => {
    const facts = { facts: [{ key: 'news', value: 'old', sources: [], vsPost: 'not_in_post' }] };
    const misfit = { obviousMisfit: true, reason: 'Sales role.' };

    it('old runs with no screen, a no-verdict screen and a not-misfit screen are not skipped', () => {
      const id = mk();
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: facts });
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
      expect(f.svc.detail(id).researchSkipped).toBeNull();
      seedRun(f, { jobId: id, kind: 'screen', state: 'done', output: null });
      expect(f.svc.list().jobs[0].researchSkipped).toBeNull();
      seedRun(f, { jobId: id, kind: 'screen', state: 'done', output: { obviousMisfit: false, reason: '' } });
      expect(f.svc.list().jobs[0].researchSkipped).toBeNull();
    });

    it('a misfit screen: summary and detail say so; the older research still shows (it is not hidden), its failure does not', () => {
      const id = mk();
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
      seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown', error: 'boom' });
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: facts });
      seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown', error: 'boom' });
      expect(f.svc.list().jobs[0].error?.run).toBe('research');
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
      seedRun(f, { jobId: id, kind: 'screen', state: 'done', output: misfit });
      seedRun(f, { jobId: id, kind: 'score', state: 'done', output: score });
      expect(f.svc.list().jobs[0]).toMatchObject({ researchSkipped: { reason: 'Sales role.' }, score: 7 });
      expect(f.svc.list().jobs[0].error).toBeUndefined();
      expect(f.svc.detail(id)).toMatchObject({ researchSkipped: { reason: 'Sales role.' }, companyResearch: { research: { facts: facts.facts } } });
    });

    it('"Research now" (a research run after the screen) or a newer finished read ends the skip', () => {
      const id = mk();
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
      seedRun(f, { jobId: id, kind: 'screen', state: 'done', output: misfit });
      seedRun(f, { jobId: id, kind: 'read', state: 'queued' });
      expect(f.svc.list().jobs[0].researchSkipped).toEqual({ reason: 'Sales role.' }); // a re-read still in flight keeps it
      f.handle.sqlite.prepare("UPDATE runs SET state = 'done' WHERE state = 'queued'").run();
      expect(f.svc.list().jobs[0].researchSkipped).toBeNull();
      const id2 = mk('https://b.com/j/2');
      seedRun(f, { jobId: id2, kind: 'read', state: 'done', output: parse });
      seedRun(f, { jobId: id2, kind: 'screen', state: 'done', output: misfit });
      seedRun(f, { jobId: id2, kind: 'research', state: 'queued' });
      expect(f.svc.detail(id2).researchSkipped).toBeNull();
      expect(f.svc.detail(id2).progress).toMatchObject({ step: 3 });
      // A research asked for while the read ran (so older than the screen) ends it too; a superseded one does not.
      const id3 = mk('https://c.com/j/3');
      seedRun(f, { jobId: id3, kind: 'read', state: 'done', output: parse });
      seedRun(f, { jobId: id3, kind: 'research', state: 'superseded' });
      seedRun(f, { jobId: id3, kind: 'screen', state: 'done', output: misfit });
      expect(f.svc.detail(id3).researchSkipped).toEqual({ reason: 'Sales role.' });
      f.handle.sqlite.prepare("UPDATE runs SET state = 'queued' WHERE job_id = ? AND kind = 'research'").run(id3);
      expect(f.svc.detail(id3).researchSkipped).toBeNull();
    });

    it('a failed quick check (interrupted by restarts) shows as its own step failure', () => {
      const id = mk();
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
      seedRun(f, { jobId: id, kind: 'screen', state: 'failed', errorKind: 'interrupted', error: 'Interrupted by restart.' });
      expect(f.svc.list().jobs[0].error).toEqual({ run: 'screen', kind: 'interrupted', message: 'Interrupted by restart.' });
    });
  });

  it('I10: rescore twice -> detail shows newest done, runs endpoint returns both', () => {
    const id = mk();
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { ...score, score: 3 } });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { ...score, score: 9 } });
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
    expect(f.svc.detail(id).scoreDetail?.score).toBe(9);
    expect(f.svc.runs(id, 'score').map((r) => JSON.parse(r.outputJson ?? 'null').score)).toEqual([3, 9]);
    expect(f.svc.runs(id, 'read')).toHaveLength(1);
    expect(f.svc.detail(id)).toMatchObject({ parse: { companyName: 'Acme' }, companyResearch: null, rounds: [], notes: '', pasted: false });
    expect(f.svc.detail(id)).not.toHaveProperty('research');
    f.handle.db.update(jobs).set({ sourceText: 'pasted post' }).where(eq(jobs.id, id)).run();
    expect(f.svc.detail(id).pasted).toBe(true);
    expect(f.svc.detail(id)).not.toHaveProperty('runCounts');
    expect(() => f.svc.detail(999)).toThrow(NotFoundException);
    expect(() => f.svc.runs(999, 'read')).toThrow(NotFoundException);
  });

  it('detail timeline lists events oldest first; the company section shows the newest done research', () => {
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
    expect(f.svc.detail(id).companyResearch?.research?.facts).toEqual([{ key: 'size' }]);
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

describe('follow-up', () => {
  const fu = (id: number) => ({ on: status(id).followUpOn, reason: status(id).followUpReason });
  const inbox = (url?: string) => {
    const id = mk(url);
    f.svc.setStatus(id, 'ingested', 'system');
    return id;
  };
  const TZ = process.env.TZ;
  afterEach(() => {
    if (TZ === undefined) delete process.env.TZ;
    else process.env.TZ = TZ;
  });

  it('a move to Applied with no follow-up sets one 7 days after the client\'s today, reason "No reply yet?"', () => {
    const id = inbox();
    f.svc.setStatus(id, 'applied', 'user', { today: '2026-11-22' });
    expect(fu(id)).toEqual({ on: '2026-11-29', reason: copy.followUpDefault });
    expect(copy.followUpDefault).toBe('No reply yet?');
    expect(f.svc.detail(id)).toMatchObject({ followUpOn: '2026-11-29', followUpReason: 'No reply yet?' });
  });

  it('the default rolls over the month and the year', () => {
    const a = inbox('https://a.com/j/1');
    const b = inbox('https://b.com/j/1');
    f.svc.setStatus(a, 'applied', 'user', { today: '2026-11-28' });
    f.svc.setStatus(b, 'applied', 'user', { today: '2026-12-29' });
    expect([fu(a).on, fu(b).on]).toEqual(['2026-12-05', '2027-01-05']);
  });

  it('with no client date the default counts from the server\'s local day', () => {
    // 2023-11-14T22:13:20Z: already the 15th in Tokyo, still the 14th in Los Angeles.
    const a = inbox('https://a.com/j/1');
    const b = inbox('https://b.com/j/1');
    process.env.TZ = 'Asia/Tokyo';
    f.svc.setStatus(a, 'applied', 'user');
    process.env.TZ = 'America/Los_Angeles';
    f.svc.setStatus(b, 'applied', 'user');
    expect([fu(a).on, fu(b).on]).toEqual(['2023-11-22', '2023-11-21']);
  });

  it('every path to Applied sets it: from the Inbox, from a later column (Board drag back), and from Done', () => {
    const later = mk('https://a.com/j/1');
    f.svc.setStatus(later, 'screening', 'user');
    f.svc.setStatus(later, 'applied', 'user', { today: '2026-11-22' });
    const done = mk('https://b.com/j/1');
    f.svc.setStatus(done, 'done', 'user', { outcome: 'Rejected' });
    f.svc.setStatus(done, 'applied', 'user', { today: '2026-11-22' });
    expect([fu(later).on, fu(done).on]).toEqual(['2026-11-29', '2026-11-29']);
  });

  it('a job that already has a follow-up keeps it, and so does a move to any other status', () => {
    const id = inbox();
    f.svc.patch(id, { followUpOn: '2026-12-10', followUpReason: 'Ask Priya' });
    f.svc.setStatus(id, 'applied', 'user', { today: '2026-11-22' });
    expect(fu(id)).toEqual({ on: '2026-12-10', reason: 'Ask Priya' });
    expect(events(id).at(-1)?.followUpSet).toBeFalsy();
    const other = inbox('https://b.com/j/1');
    f.svc.setStatus(other, 'screening', 'user', { today: '2026-11-22' });
    expect(fu(other)).toEqual({ on: null, reason: null });
  });

  /** A job at `from` with a follow-up of its own on `on`. */
  const waiting = (from: Status, on: string | null, url?: string) => {
    const id = inbox(url);
    f.svc.setStatus(id, from, 'user', { today: '2026-11-01' });
    f.svc.patch(id, on ? { followUpOn: on, followUpReason: 'Ask Priya' } : { followUpOn: null });
    return id;
  };

  it.each([
    ['applied', 'screening'], ['applied', 'interviewing'], ['applied', 'offered'], ['applied', 'negotiation'],
    ['screening', 'interviewing'], ['screening', 'offered'], ['interviewing', 'offered'], ['interviewing', 'negotiation'],
  ] as const)('the person\'s move %s -> %s clears a follow-up that is due, today or before, and Undo puts it back', (from, to) => {
    for (const [i, on] of ['2026-11-22', '2026-11-02'].entries()) {
      const id = waiting(from, on, `https://${i}.example.com/j/1`);
      const r = f.svc.setStatus(id, to, 'user', { today: '2026-11-22' });
      expect([r.followUpCleared, fu(id)]).toEqual([true, { on: null, reason: null }]);
      f.svc.undoMove(id, r.eventId!);
      expect([status(id).status, fu(id)]).toEqual([from, { on, reason: 'Ask Priya' }]);
    }
  });

  it('a follow-up in the future stays, and a job with none is told nothing', () => {
    const later = waiting('applied', '2026-11-23', 'https://a.com/j/1');
    const none = waiting('applied', null, 'https://b.com/j/1');
    expect(f.svc.setStatus(later, 'screening', 'user', { today: '2026-11-22' }).followUpCleared).toBeUndefined();
    expect(f.svc.setStatus(none, 'screening', 'user', { today: '2026-11-22' }).followUpCleared).toBeUndefined();
    expect([fu(later), fu(none)]).toEqual([{ on: '2026-11-23', reason: 'Ask Priya' }, { on: null, reason: null }]);
  });

  it('a move back, a move from the Inbox or from Offered, and the app\'s own move leave a due follow-up', () => {
    const cases = [['screening', 'applied', 'user'], ['offered', 'negotiation', 'user'], ['applied', 'screening', 'system']] as const;
    const ids = cases.map(([from, to, by], i) => {
      const id = waiting(from, '2026-11-02', `https://${i}.example.com/j/1`);
      f.svc.setStatus(id, to, by, { today: '2026-11-22' });
      return id;
    });
    const fresh = inbox('https://z.com/j/1');
    f.svc.patch(fresh, { followUpOn: '2026-11-02', followUpReason: 'Ask Priya' });
    f.svc.setStatus(fresh, 'screening', 'user', { today: '2026-11-22' });
    expect([...ids, fresh].map((id) => fu(id).on)).toEqual(['2026-11-02', '2026-11-02', '2026-11-02', '2026-11-02']);
  });

  it('Undo keeps a follow-up the person set since the move cleared one', () => {
    const id = waiting('applied', '2026-11-02');
    const r = f.svc.setStatus(id, 'screening', 'user', { today: '2026-11-22' });
    f.svc.patch(id, { followUpOn: '2026-12-10', followUpReason: 'Call' });
    f.svc.undoMove(id, r.eventId!);
    expect([status(id).status, fu(id)]).toEqual(['applied', { on: '2026-12-10', reason: 'Call' }]);
  });

  it('with no client date (an old page) due is judged by the server\'s local day', () => {
    // The fixture clock: 2023-11-14T22:13:20Z, the 15th in Tokyo.
    const today = waiting('applied', '2023-11-15', 'https://a.com/j/1');
    const after = waiting('applied', '2023-11-16', 'https://b.com/j/1');
    process.env.TZ = 'Asia/Tokyo';
    f.svc.setStatus(today, 'screening', 'user');
    f.svc.setStatus(after, 'screening', 'user');
    expect([fu(today).on, fu(after).on]).toEqual([null, '2023-11-16']);
  });

  it('a move to Done clears the date and reason, by the user and by auto-dismiss', () => {
    const a = inbox('https://a.com/j/1');
    f.svc.setStatus(a, 'applied', 'user', { today: '2026-11-22' });
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Rejected' });
    expect(fu(a)).toEqual({ on: null, reason: null });
    const b = inbox('https://b.com/j/1');
    f.svc.patch(b, { followUpOn: '2026-12-10', followUpReason: 'r' });
    f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    f.scoreDone(b, 2);
    expect(status(b).status).toBe('done');
    expect(fu(b)).toEqual({ on: null, reason: null });
  });

  it('a failed move to Done leaves the follow-up', () => {
    const id = inbox();
    f.svc.patch(id, { followUpOn: '2026-12-10' });
    f.handle.sqlite.exec('drop table status_events');
    expect(() => f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' })).toThrow();
    expect(fu(id).on).toBe('2026-12-10');
  });

  it('undo of "I applied" takes the default follow-up back with the move', () => {
    const id = inbox();
    f.svc.setStatus(id, 'applied', 'user', { today: '2026-11-22' });
    f.svc.setStatus(id, 'ingested', 'user');
    expect(status(id).status).toBe('ingested');
    expect(fu(id)).toEqual({ on: null, reason: null });
  });

  it.each([
    ['date', { followUpOn: '2026-12-15' }, { on: '2026-12-15', reason: 'No reply yet?' }],
    ['reason', { followUpReason: 'Call Priya' }, { on: '2026-11-29', reason: 'Call Priya' }],
    ['cleared', { followUpOn: null }, { on: null, reason: null }],
  ] as const)('undo of "I applied" keeps the follow-up the user changed since the move (%s)', (_, edit, want) => {
    const id = inbox();
    f.svc.setStatus(id, 'applied', 'user', { today: '2026-11-22' });
    f.svc.patch(id, edit);
    f.svc.setStatus(id, 'ingested', 'user');
    expect(status(id).status).toBe('ingested');
    expect(fu(id)).toEqual(want);
  });

  it('an edit that leaves the follow-up alone (notes) does not stop undo from taking the default back', () => {
    const id = inbox();
    f.svc.setStatus(id, 'applied', 'user', { today: '2026-11-22' });
    f.svc.patch(id, { notes: 'n' });
    f.svc.setStatus(id, 'ingested', 'user');
    expect(fu(id)).toEqual({ on: null, reason: null });
  });

  it('undo of "I applied" keeps a follow-up the job had before the move', () => {
    const id = inbox();
    f.svc.patch(id, { followUpOn: '2026-12-10', followUpReason: 'Ask Priya' });
    f.svc.setStatus(id, 'applied', 'user', { today: '2026-11-22' });
    f.svc.setStatus(id, 'ingested', 'user');
    expect(fu(id)).toEqual({ on: '2026-12-10', reason: 'Ask Priya' });
  });

  it('patch sets, moves and clears it; clearing the date drops the reason; a reason needs a date', () => {
    const id = mk();
    expect(f.svc.detail(id)).toMatchObject({ followUpOn: null, followUpReason: null });
    expect(() => f.svc.patch(id, { followUpReason: 'x' })).toThrow(BadRequestException);
    f.svc.patch(id, { followUpOn: '2026-11-25' });
    f.svc.patch(id, { followUpReason: 'Ask about the team' });
    f.svc.patch(id, { followUpOn: '2026-12-02' });
    expect(fu(id)).toEqual({ on: '2026-12-02', reason: 'Ask about the team' });
    f.svc.patch(id, { followUpReason: '' });
    expect(fu(id).reason).toBeNull();
    f.svc.patch(id, { followUpReason: 'again' });
    f.svc.patch(id, { followUpOn: null });
    expect(fu(id)).toEqual({ on: null, reason: null });
    expect(f.svc.list().jobs[0]).toMatchObject({ followUpOn: null, followUpReason: null });
  });

  it('a Done or archived job takes no new date or reason (Up next never shows it), but one it has can be cleared', () => {
    const done = mk('https://a.com/j/1');
    f.svc.setStatus(done, 'done', 'user', { outcome: 'Rejected' });
    const archived = mk('https://b.com/j/1');
    f.svc.patch(archived, { followUpOn: '2026-12-10', followUpReason: 'Ask Priya' });
    f.svc.patch(archived, { archived: true });
    expect(() => f.svc.patch(done, { followUpOn: '2026-12-10' })).toThrow('A finished job has no follow-up. Move it out of Finished first.');
    expect(() => f.svc.patch(archived, { followUpOn: '2026-12-11' })).toThrow('Restore the job first.');
    expect(() => f.svc.patch(archived, { followUpReason: 'x' })).toThrow('Restore the job first.');
    expect(() => f.svc.patch(mk('https://c.com/j/1'), { archived: true, followUpOn: '2026-12-10' })).toThrow('Restore the job first.');
    expect([fu(done), fu(archived)]).toEqual([{ on: null, reason: null }, { on: '2026-12-10', reason: 'Ask Priya' }]);
    // A follow-up saved on a Done job before this rule (or by an older client) can still go.
    f.handle.sqlite.prepare("UPDATE jobs SET follow_up_on = '2026-12-01', follow_up_reason = 'old' WHERE id = ?").run(done);
    f.svc.patch(done, { followUpOn: null });
    f.svc.patch(archived, { followUpOn: null });
    expect([fu(done), fu(archived)]).toEqual([{ on: null, reason: null }, { on: null, reason: null }]);
    // Restoring in the same request makes the job live again, so it may set one.
    f.svc.patch(archived, { archived: false, followUpOn: '2026-12-12' });
    expect(fu(archived).on).toBe('2026-12-12');
  });
});

describe('an archived job takes no AI work (item 152)', () => {
  const REFUSAL = new BadRequestException('Restore the job first');
  /** An archived job beside a live one, both with pasted text; the enqueue log starts empty. */
  const pair = () => {
    const [arch, live] = [mk('https://a.com/j/1'), mk('https://b.com/j/1')];
    for (const id of [arch, live]) f.handle.db.update(jobs).set({ sourceText: 'pasted', clientOverride: 'Acme' }).where(eq(jobs.id, id)).run();
    f.svc.patch(arch, { archived: true });
    f.calls.length = 0;
    return { arch, live };
  };

  it.each([
    ['read from the link', 'read', true, {}],
    ['screen', 'screen', false, {}],
    ['research with a typed client', 'research', false, { client: 'Stripe' }],
    ['score', 'score', false, {}],
  ] as const)('%s: refused on the archived job, nothing enqueued or written; the live job queues', (_l, kind, fromLink, opts) => {
    const { arch, live } = pair();
    const before = status(arch);
    expect(() => f.svc.run(arch, kind, fromLink, opts)).toThrow(REFUSAL);
    expect(f.calls).toEqual([]);
    expect(status(arch)).toEqual(before);
    f.svc.run(live, kind, fromLink, opts);
    expect(f.calls.map((c) => [c.jobId, c.kind])).toEqual([[live, kind]]);
  });

  it('Don\'t adjust is refused and the flag rolls back; the live job takes it', () => {
    const { arch, live } = pair();
    expect(() => f.svc.setAdjust(arch, false)).toThrow(REFUSAL);
    expect([status(arch).noAdjust, f.calls]).toEqual([false, []]);
    f.svc.setAdjust(live, false);
    expect([status(live).noAdjust, f.calls.map((c) => c.jobId)]).toEqual([true, [live]]);
  });

  it('the automatic stale request stays a silent no-op', () => {
    const { arch } = pair();
    expect(() => f.svc.run(arch, 'research', false, { intent: 'stale' })).not.toThrow();
    expect(f.calls).toEqual([]);
  });

  it('Read it: pasted text is refused and nothing written; the live job queues', async () => {
    const { arch, live } = pair();
    await expect(f.svc.setSource(arch, { text: 'new post' })).rejects.toThrow(REFUSAL);
    expect([status(arch).sourceText, f.calls]).toEqual(['pasted', []]);
    await f.svc.setSource(live, { text: 'new post' });
    expect(f.calls.map((c) => [c.jobId, c.kind])).toEqual([[live, 'read']]);
  });

  it('Read it: an Archive landing while the PDF is read is refused too', async () => {
    const { live: id } = pair();
    const reading = f.svc.setSource(id, { pdfPath: FIXTURE_PDF });
    f.svc.patch(id, { archived: true });
    await expect(reading).rejects.toThrow(REFUSAL);
    expect([status(id).sourceText, f.calls]).toEqual(['pasted', []]);
  });
});

describe('run: research intents, the stale guard and a typed client', () => {
  const post = { companyName: 'Ladders', positionTitle: 'Eng' };
  const facts = [{ key: 'news', value: 'x', sources: [], vsPost: 'not_in_post' }];
  const rec = (name = 'Stripe') => ({ client: { name, how: 'post' }, companyKey: companyKey(name), facts });
  const hit = (name = 'Stripe') => ({ client: { name, how: 'post' }, companyKey: companyKey(name) });
  const old = { facts };
  const misfit = { obviousMisfit: true, reason: 'Sales role.' };
  const row = (id: number) => f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!;
  /** A job read and then researched `ago` ms before the clock; the enqueue log starts empty. */
  const researched = (output: unknown, ago = 40 * DAY, url = 'https://a.com/j/1') => {
    const id = mk(url);
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: post });
    const t = f.clock.t - ago;
    seedRun(f, { jobId: id, kind: 'research', state: 'done', output, startedAt: t, finishedAt: t });
    f.calls.length = 0;
    return id;
  };
  const stale = (id: number) => f.svc.run(id, 'research', false, { intent: 'stale' });

  describe('I13 the stale guard: each arm writes nothing', () => {
    it.each([
      ['a read is live', (id: number) => seedRun(f, { jobId: id, kind: 'read', state: 'queued' })],
      ['a quick check is live', (id: number) => seedRun(f, { jobId: id, kind: 'screen', state: 'running' })],
      ['a research is live', (id: number) => seedRun(f, { jobId: id, kind: 'research', state: 'queued' })],
      ['the newest research failed', (id: number) => seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown', intent: 'refresh' })],
      ['the newest research was cut (archive)', (id: number) => seedRun(f, { jobId: id, kind: 'research', state: 'superseded' })],
      ['the quick check skipped research after a re-read', (id: number) => {
        seedRun(f, { jobId: id, kind: 'read', state: 'done', output: post });
        seedRun(f, { jobId: id, kind: 'screen', state: 'done', output: misfit });
      }],
      ['the job is Done', (id: number) => f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' })],
      ['the job is archived', (id: number) => f.handle.db.update(jobs).set({ archivedAt: new Date(f.clock.t) }).where(eq(jobs.id, id)).run()],
    ])('%s', (_l, arrange) => {
      const id = researched(rec());
      arrange(id);
      f.calls.length = 0;
      stale(id);
      expect(f.calls).toEqual([]);
    });

    it.each([
      ['fresh: researched 30 days less 1 ms ago', rec(), 30 * DAY - 1],
      ['nothing shown: the research found no client', { client: null, why: 'Low confidence.' }, 40 * DAY],
      ['nothing shown: a malformed output', 'not json', 40 * DAY],
    ])('%s', (_l, output, ago) => {
      const id = researched(output, ago);
      if (output === 'not json') f.handle.sqlite.prepare("UPDATE runs SET output_json = '{bad' WHERE kind = 'research'").run();
      stale(id);
      expect(f.calls).toEqual([]);
    });

    it("a reused record another job refreshed yesterday is fresh, though this job's own run is 40 days old", () => {
      const a = researched(rec(), 40 * DAY);
      const b = researched(hit(), 40 * DAY, 'https://b.com/j/2');
      const t = f.clock.t - DAY;
      seedRun(f, { jobId: a, kind: 'research', state: 'done', output: rec(), startedAt: t, finishedAt: t });
      f.calls.length = 0;
      stale(b);
      expect(f.calls).toEqual([]);
    });
  });

  describe('I13 a stale request that passes runs research stored as refresh', () => {
    const refresh = (id: number) => [{ jobId: id, kind: 'research', roundId: undefined, intent: 'refresh' }];
    it('a live score does not block it', () => {
      const id = researched(rec());
      seedRun(f, { jobId: id, kind: 'score', state: 'running' });
      stale(id);
      expect(f.calls).toEqual(refresh(id));
    });
    it('a record exactly 30 days old', () => {
      const id = researched(rec(), 30 * DAY);
      stale(id);
      expect(f.calls).toEqual(refresh(id));
    });
    it('an old-shape job researched 40 days ago', () => {
      const id = researched(old);
      stale(id);
      expect(f.calls).toEqual(refresh(id));
    });
    it("a cache hit dated by the record it reused (40 days), not by this job's run (1 day)", () => {
      researched(rec(), 40 * DAY);
      const b = researched(hit(), DAY, 'https://b.com/j/2');
      stale(b);
      expect(f.calls).toEqual(refresh(b));
    });
    it('an explicit refresh needs no guard (fresh record)', () => {
      const id = researched(rec(), DAY);
      f.svc.run(id, 'research', false, { intent: 'refresh' });
      expect(f.calls).toEqual(refresh(id));
    });
  });

  describe('I8 a request with neither intent nor client', () => {
    it('Retry after a failed refresh stores refresh; after a failed plain research it stays plain', () => {
      const id = researched(rec(), DAY);
      seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown', intent: 'refresh' });
      f.svc.run(id, 'research');
      expect(f.calls).toEqual([{ jobId: id, kind: 'research', roundId: undefined, intent: 'refresh' }]);
      seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown' });
      f.calls.length = 0;
      f.svc.run(id, 'research');
      expect(f.calls).toEqual([{ jobId: id, kind: 'research', roundId: undefined }]);
    });
    it('a cut (superseded) refresh is not inherited; Restore passes it instead', () => {
      const id = researched(rec(), DAY);
      seedRun(f, { jobId: id, kind: 'research', state: 'superseded', intent: 'refresh' });
      f.svc.run(id, 'research');
      expect(f.calls).toEqual([{ jobId: id, kind: 'research', roundId: undefined }]);
    });
    it('"Research now" after a re-read whose research the quick check skipped stays plain', () => {
      const id = researched(rec(), DAY);
      seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown', intent: 'refresh' });
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: post });
      seedRun(f, { jobId: id, kind: 'screen', state: 'done', output: misfit });
      f.svc.run(id, 'research');
      expect(f.calls).toEqual([{ jobId: id, kind: 'research', roundId: undefined }]);
    });
    it('an intent sent with another kind is never stored, and the stale guard (it would refuse: fresh record) never stops it', () => {
      const id = researched(rec(), DAY);
      f.svc.run(id, 'score', false, { intent: 'refresh' });
      f.svc.run(id, 'score', false, { intent: 'stale' });
      expect(f.calls).toEqual([{ jobId: id, kind: 'score', roundId: undefined }, { jobId: id, kind: 'score', roundId: undefined }]);
    });
    it('a score Retry never carries the refresh', () => {
      const id = researched(rec(), DAY);
      seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown', intent: 'refresh' });
      f.svc.run(id, 'score');
      expect(f.calls).toEqual([{ jobId: id, kind: 'score', roundId: undefined }]);
    });
  });

  describe('I12 a covered refresh failure shows no generic error', () => {
    it.each([
      ['own record', rec()],
      ['a record reused from another job', hit()],
      ['old shape', old],
    ])('%s', (_l, output) => {
      const id = researched(output, DAY);
      seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown', error: 'boom', intent: 'refresh' });
      expect(f.svc.list().jobs[0].error).toBeUndefined();
    });
    it.each([
      ['after a re-read with no research since', (id: number) => seedRun(f, { jobId: id, kind: 'read', state: 'done', output: post })],
      ['a plain research failure', (id: number) => f.handle.sqlite.prepare('UPDATE runs SET intent = NULL WHERE job_id = ?').run(id)],
      ['the research since the read found no client', (id: number) =>
        f.handle.sqlite.prepare("UPDATE runs SET output_json = ? WHERE job_id = ? AND state = 'done' AND kind = 'research'").run(JSON.stringify({ client: null }), id)],
    ])('not covered: %s', (_l, arrange) => {
      const id = researched(rec(), DAY);
      seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown', error: 'boom', intent: 'refresh' });
      arrange(id);
      expect(f.svc.list().jobs[0].error).toMatchObject({ run: 'research', message: 'boom' });
    });
  });

  describe('I7 and I16 a typed client', () => {
    const typed = (id: number, client: string) => f.svc.run(id, 'research', false, { client });
    it('an all-generic name is refused as a placeholder, a name with no letters plainly, with nothing stored or run', () => {
      const id = researched(rec(), DAY);
      for (const n of ['Confidential', 'Confidential Client, Inc.', 'The Company', 'Confidential (Fintech)', 'Stealth (AI startup)']) {
        expect(() => typed(id, n)).toThrow("That is a placeholder, not a company name. Type the employer's name.");
      }
      for (const n of ['!!!', ' - ']) expect(() => typed(id, n)).toThrow(/^Type the company's name\.$/);
      expect(row(id).clientOverride).toBeNull();
      expect(f.calls).toEqual([]);
    });
    it('"Acme (Europe)" is accepted and stored with its tail as typed', () => {
      const id = researched(rec(), DAY);
      typed(id, 'Acme (Europe)');
      expect(row(id).clientOverride).toBe('Acme (Europe)');
    });
    it('"Unknown Worlds Entertainment" is stored and runs a plain research', () => {
      const id = researched(rec(), DAY);
      typed(id, 'Unknown Worlds Entertainment');
      expect(row(id).clientOverride).toBe('Unknown Worlds Entertainment');
      expect(f.calls).toEqual([{ jobId: id, kind: 'research', roundId: undefined }]);
    });
    it.each(['-Acme $HOME | [x] *', 'Acme Corp'])('a hostile name (whitespace already collapsed by the route) is stored as sent: %j', (n) => {
      const id = researched(rec(), DAY);
      typed(id, n);
      expect(row(id).clientOverride).toBe(n);
      expect(f.calls).toHaveLength(1);
    });
    it('after a covered refresh failure it is a plain run (it inherits nothing), and its own failure is not covered', () => {
      const id = researched(rec(), DAY);
      seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown', error: 'boom', intent: 'refresh' });
      typed(id, 'Turing');
      expect(f.calls).toEqual([{ jobId: id, kind: 'research', roundId: undefined }]);
      seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown', error: 'typed boom' });
      expect(f.svc.list().jobs[0].error).toMatchObject({ run: 'research', message: 'typed boom' });
    });
    it('the same company as the research done since the read: stored, nothing runs', () => {
      const id = researched(rec('Stripe'), DAY);
      typed(id, 'Stripe, Inc.');
      expect(row(id).clientOverride).toBe('Stripe, Inc.');
      expect(f.calls).toEqual([]);
    });
    it.each([
      ['after a failed typed run', (id: number) => seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown' })],
      ['after a re-read', (id: number) => seedRun(f, { jobId: id, kind: 'read', state: 'done', output: post })],
      ['while a research is live', (id: number) => seedRun(f, { jobId: id, kind: 'research', state: 'queued' })],
    ])('the same company %s runs', (_l, arrange) => {
      const id = researched(rec('Stripe'), DAY);
      arrange(id);
      f.calls.length = 0;
      typed(id, 'Stripe');
      expect(f.calls).toEqual([{ jobId: id, kind: 'research', roundId: undefined }]);
    });
    it("a failed run's leftover output is not a settled company", () => {
      const id = researched(rec('Stripe'), DAY);
      seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown', output: rec('Stripe') });
      typed(id, 'Stripe');
      expect(f.calls).toHaveLength(1);
    });
    it('another company runs; a research that found no client matches nothing', () => {
      const a = researched(rec('Stripe'), DAY);
      const b = researched({ client: null, why: 'x' }, DAY, 'https://b.com/j/2');
      typed(a, 'Turing');
      typed(b, 'Stripe');
      expect(f.calls.map((c) => c.jobId)).toEqual([a, b]);
    });
    it.each(['score', 'read', 'screen'] as const)('a client sent with a %s run is not stored and the run still queues', (kind) => {
      const id = researched(rec('Stripe'), DAY);
      f.svc.run(id, kind, false, { client: 'Stripe' });
      expect(row(id).clientOverride).toBeNull();
      expect(f.calls).toEqual([{ jobId: id, kind, roundId: undefined }]);
    });
    it('an enqueue that throws leaves client_override unchanged', () => {
      const id = researched(rec(), DAY);
      f.svc.run(id, 'research', false, { client: 'Turing' });
      f.enq.enqueue = () => {
        throw new Error('queue down');
      };
      expect(() => typed(id, 'Robert Half')).toThrow('queue down');
      expect(row(id).clientOverride).toBe('Turing');
    });
  });
});

describe('job view: the resolved company, labels, the company section and refresh dismissals', () => {
  const legacy = { companyName: 'Acme Corp', positionTitle: 'Eng' };
  const ladders = { companyName: 'Ladders', positionTitle: 'Eng', postedBy: [{ name: 'Ladders', kind: 'aggregator' }], employer: null };
  const facts = [{ key: 'news', value: 'x', sources: [], vsPost: 'confirmed' }];
  const found = (name = 'Turing') => ({ client: { name, how: 'search' }, companyKey: companyKey(name), facts });
  const hit = (name = 'Turing') => ({ client: { name, how: 'search' }, companyKey: companyKey(name) });
  const old = { facts };
  const none = { client: null, why: 'Nobody says.' };
  const iso = (t: number) => new Date(t).toISOString();
  /** A job read with `post`, then researched with `output` (when given) `ago` ms before the clock. */
  const job = (post: object, output?: unknown, ago = DAY, url = 'https://a.com/j/1') => {
    const id = mk(url);
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: post });
    const t = f.clock.t - ago;
    if (output !== undefined) seedRun(f, { jobId: id, kind: 'research', state: 'done', output, startedAt: t, finishedAt: t });
    return id;
  };
  const summary = (id: number) => f.svc.list().jobs.find((j) => j.id === id)!;
  const section = (id: number) => f.svc.detail(id).companyResearch;

  describe('I15 JobSummary.company is never null after a read', () => {
    it.each([
      ['old-shape research on a legacy parse', legacy, old, 'Acme Corp', 'post'],
      ['research that found no client', ladders, none, 'Client not named', 'notNamed'],
      ['a found client', ladders, found(), 'Turing', 'client'],
      ['a typed client that is the poster (Ladders via Ladders) reads "posted by"', ladders, { ...found('Ladders'), client: { name: 'Ladders', how: 'user' } }, 'Ladders', 'poster'],
      ['a found client that is the poster by key (Ladders Inc via Ladders) reads "posted by"', ladders, found('Ladders Inc'), 'Ladders Inc', 'poster'],
      ['no research yet: a named employer', { ...ladders, employer: 'Turing' }, undefined, 'Turing', 'post'],
      ['no research yet: an employer that is the poster', { ...ladders, employer: 'Ladders Inc.' }, undefined, 'Ladders', 'poster'],
      ['no research yet: the post\'s company "Ladders Inc" is the poster "Ladders" by key', { ...ladders, companyName: 'Ladders Inc' }, undefined, 'Ladders Inc', 'poster'],
      ['no research yet: a direct post', { ...ladders, postedBy: [] }, undefined, 'Ladders', 'post'],
    ])('%s', (_l, post, output, want, source) => {
      const id = job(post, output);
      expect(summary(id)).toMatchObject({ company: want, companySource: source });
    });
    it('no read: no company and no source', () => {
      const id = mk('https://z.com/j/9');
      expect(summary(id)).toMatchObject({ company: null, companySource: null });
    });
    it('a re-read drops the client the earlier research found', () => {
      const id = job(ladders, found());
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { ...ladders, employer: 'Stripe' } });
      expect(summary(id).company).toBe('Stripe');
    });
    it('list() survives malformed read and research rows on another job (2-job fixture)', () => {
      const a = job(ladders, found(), DAY, 'https://a.com/j/1');
      const b = job(ladders, found(), DAY, 'https://b.com/j/2');
      f.handle.sqlite.prepare("UPDATE runs SET output_json = '{bad' WHERE job_id = ?").run(b);
      const l = f.svc.list().jobs;
      expect(l.find((j) => j.id === a)?.company).toBe('Turing');
      expect(l.find((j) => j.id === b)?.company).toBeNull();
      expect(section(a)?.research?.name).toBe('Turing');
      expect(section(b)).toBeNull();
    });
    it('the duplicateOf job carries the resolved company, its source, posters and link', () => {
      const a = job(ladders, found(), DAY, 'https://a.com/j/1');
      const b = job(ladders, undefined, DAY, 'https://b.com/j/2');
      f.handle.db.update(jobs).set({ duplicateOf: a }).where(eq(jobs.id, b)).run();
      expect(summary(b).duplicateOf).toEqual({ id: a, company: 'Turing', companySource: 'client', via: ['Ladders'], url: 'https://a.com/j/1', status: summary(a).status, archived: false, title: 'Eng', history: expect.any(Array) });
    });
    // The duplicate note and "Researched for another job (…)" name the other job in a sentence: the web names a job with no client found by
    // its post, so the server sends the other job's company source and posters, as it does for the job itself.
    it.each([
      ['while the client search runs', (id: number) => seedRun(f, { jobId: id, kind: 'research', state: 'running' })],
      ['after the client search failed', (id: number) => seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown' })],
      ['after the quick check skipped research', (id: number) => seedRun(f, { jobId: id, kind: 'screen', state: 'done', output: { obviousMisfit: true, reason: 'Sales.' } })],
    ])('the duplicateOf job of a Ladders post with no client %s carries the poster source and its chain', (_l, then) => {
      const a = job({ ...ladders, postedBy: [{ name: 'Ladders (theladders.com)', kind: 'aggregator' }, { name: 'Dice', kind: 'aggregator' }] }, undefined, DAY, 'https://a.com/j/1');
      then(a);
      const b = job(ladders, undefined, DAY, 'https://b.com/j/2');
      f.handle.db.update(jobs).set({ duplicateOf: a }).where(eq(jobs.id, b)).run();
      expect(summary(a).companySource).toBe('poster');
      const { company, companySource, via, url } = summary(a);
      expect(summary(b).duplicateOf).toEqual({ id: a, company, companySource: 'poster', via: ['Ladders', 'Dice'], url, status: summary(a).status, archived: false, title: 'Eng', history: expect.any(Array) });
      expect(companySource).toBe('poster');
    });
    it('the duplicateOf job of a post whose search found no client carries notNamed and its posters', () => {
      const a = job(ladders, none, DAY, 'https://a.com/j/1');
      const b = job(ladders, undefined, DAY, 'https://b.com/j/2');
      f.handle.db.update(jobs).set({ duplicateOf: a }).where(eq(jobs.id, b)).run();
      expect(summary(b).duplicateOf).toEqual({ id: a, company: summary(a).company, companySource: 'notNamed', via: ['Ladders'], url: 'https://a.com/j/1', status: summary(a).status, archived: false, title: 'Eng', history: expect.any(Array) });
    });
  });

  it('via holds the poster names; [] for a legacy parse', () => {
    expect(summary(job(ladders)).via).toEqual(['Ladders']);
    expect(summary(job(legacy, undefined, DAY, 'https://b.com/j/2')).via).toEqual([]);
  });

  describe('a legacy parse names the poster the client search found since the read', () => {
    const searched = (name: string, poster?: string | null) => ({ ...found(name), client: { name, how: 'search', poster } });
    it.each([
      ['a legacy parse with a searched poster', legacy, searched('Trase Systems', 'Ladders'), ['Ladders'], 'client'],
      ['a direct search result (no poster stored)', legacy, searched('Trase Systems', null), [], 'client'],
      ['a client searched before the poster was kept', legacy, searched('Trase Systems'), [], 'client'],
      ['a parse with the chain ignores the client\'s poster', { ...ladders, postedBy: [{ name: 'Dice', kind: 'aggregator' }] }, searched('Trase Systems', 'Ladders'), ['Dice'], 'client'],
      ['a direct post never gains a via', { ...ladders, postedBy: [] }, searched('Trase Systems', 'Ladders'), [], 'client'],
      ['a client that is the poster by key reads "posted by"', legacy, searched('Ladders Inc', 'Ladders'), ['Ladders'], 'poster'],
    ])('%s', (_l, post, output, via, source) => {
      const id = job(post, output);
      expect(summary(id)).toMatchObject({ via, companySource: source });
      expect(f.svc.detail(id)).toMatchObject({ via, companySource: source });
    });

    it.each([
      ['a typed client keeps the via', 'Turing', 'client'],
      ['typing the poster\'s name reads "posted by"', 'Ladders', 'poster'],
    ])('the searched poster survives a client typed after it: %s', (_l, typed, source) => {
      const id = job(legacy, searched('Trase Systems', 'Ladders'), 2 * DAY);
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { ...found(typed), client: { name: typed, how: 'user' } }, startedAt: f.clock.t - DAY, finishedAt: f.clock.t - DAY });
      expect(summary(id)).toMatchObject({ company: typed, via: ['Ladders'], companySource: source });
    });

    it.each([5, {}, ['Ladders'], true, '', '  '])('a malformed stored poster (%j) is no poster and never breaks the list', (poster) => {
      const id = job(legacy, { ...found('Trase Systems'), client: { name: 'Trase Systems', how: 'search', poster } });
      expect(summary(id)).toMatchObject({ company: 'Trase Systems', via: [], companySource: 'client' });
      expect(f.svc.detail(id).via).toEqual([]);
    });

    it('research from before a re-read gives no via; another job\'s ref to it names the poster', () => {
      const a = job(legacy, searched('Trase Systems', 'Ladders'));
      seedRun(f, { jobId: a, kind: 'read', state: 'done', output: legacy });
      expect(summary(a).via).toEqual([]);
      const b = job(legacy, searched('Trase Systems', 'Ladders'), DAY, 'https://b.com/j/2');
      const c = job(legacy, undefined, DAY, 'https://c.com/j/3');
      f.handle.db.update(jobs).set({ duplicateOf: b }).where(eq(jobs.id, c)).run();
      expect(summary(c).duplicateOf).toMatchObject({ id: b, company: 'Trase Systems', via: ['Ladders'] });
    });
  });

  describe('progress.label while research runs', () => {
    it.each([
      ['a typed client', ladders, 'Turing', 'Researching Turing', 'researching'],
      ['a poster and nothing else', ladders, null, 'Looking for the client Ladders is hiring for', 'finding'],
      ['a legacy parse', legacy, null, 'Researching the company', 'researching'],
    ])('%s', (_l, post, override, want, phase) => {
      const id = job(post);
      f.handle.db.update(jobs).set({ clientOverride: override }).where(eq(jobs.id, id)).run();
      seedRun(f, { jobId: id, kind: 'research', state: 'running' });
      expect(summary(id).progress).toEqual({ step: 3, label: want, phase });
    });
    it('only a research run has a phase', () => {
      const id = job(ladders);
      seedRun(f, { jobId: id, kind: 'score', state: 'running' });
      expect(summary(id).progress).toEqual({ step: 4, label: 'Scoring fit' });
    });
    it('a client the research since the read found by search is kept', () => {
      const id = job(ladders, found());
      seedRun(f, { jobId: id, kind: 'research', state: 'running' });
      expect(summary(id).progress?.label).toBe('Researching Turing');
    });
  });

  describe('a poster the parse describes ("Ladders (theladders.com)") shows and keys as its name', () => {
    const DL = 'Ladders (theladders.com)';
    const described = { ...ladders, employer: DL, postedBy: [{ name: DL, kind: 'aggregator' }] };
    it('the research label looks for the client behind Ladders, not "Researching Ladders"', () => {
      const id = job(described);
      seedRun(f, { jobId: id, kind: 'research', state: 'running' });
      expect(summary(id).progress?.label).toBe('Looking for the client Ladders is hiring for');
    });
    it('via and the detail parse (which the section chain reads) name Ladders', () => {
      const id = job(described, found());
      expect(summary(id).via).toEqual(['Ladders']);
      expect(f.svc.detail(id).parse?.postedBy).toEqual([{ name: 'Ladders', kind: 'aggregator' }]);
    });
    it('a hostile described poster is cut the same way on a 2-job fixture', () => {
      const a = job({ ...ladders, postedBy: [{ name: '-Evil $HOME | [x] *', kind: 'agency' }] }, undefined, DAY, 'https://a.com/j/1');
      const b = job(described, undefined, DAY, 'https://b.com/j/2');
      expect(summary(a).via).toEqual(['-Evil $HOME |']);
      expect(summary(b).via).toEqual(['Ladders']);
    });
  });

  describe('detail companyResearch', () => {
    // F4: the chain pairs the client with the post it came from, so the view says whether that research ran since the newest read.
    it('sinceRead: true for research done since the newest read, also when it reused another job\'s record', () => {
      const a = job(ladders, found(), 2 * DAY, 'https://a.com/j/1');
      const b = job({ ...ladders, positionTitle: 'Staff Eng' }, hit(), DAY, 'https://b.com/j/2');
      expect(section(a)).toMatchObject({ sinceRead: true, research: { own: true } });
      expect(section(b)).toMatchObject({ sinceRead: true, research: { own: false } });
    });
    it('sinceRead: false after a re-read the quick check skipped: the shown research is from the earlier read', () => {
      const id = job(ladders, found(), 2 * DAY);
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: ladders });
      seedRun(f, { jobId: id, kind: 'screen', state: 'done', output: { obviousMisfit: true, reason: 'Sales role.' } });
      expect(summary(id).researchSkipped).toEqual({ reason: 'Sales role.' });
      expect(section(id)).toMatchObject({ sinceRead: false, client: { name: 'Turing' } });
    });
    it.each(['failed', 'queued', 'running'] as const)('sinceRead: false after a re-read whose research is %s: the shown research is from the earlier read', (state) => {
      const id = job(ladders, found(), 2 * DAY);
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: ladders });
      seedRun(f, { jobId: id, kind: 'research', state });
      expect(section(id)).toMatchObject({ sinceRead: false, client: { name: 'Turing' } });
    });
    it('is null before any research is done', () => {
      const id = job(ladders);
      seedRun(f, { jobId: id, kind: 'research', state: 'running' });
      expect(section(id)).toBeNull();
    });
    it('two jobs on one company: the second shows the first job\'s record, not own', () => {
      const a = job(ladders, found(), 2 * DAY, 'https://a.com/j/1');
      const b = job({ ...ladders, positionTitle: 'Staff Eng' }, hit(), DAY, 'https://b.com/j/2');
      expect(section(a)?.research).toEqual({ name: 'Turing', researchedAt: iso(f.clock.t - 2 * DAY), keptUntil: iso(f.clock.t + 28 * DAY), stale: false, forJob: null, own: true, old: false, summaries: null, facts });
      expect(section(a)?.pay).toBeNull();
      expect(section(b)).toMatchObject({
        client: { name: 'Turing', how: 'search' },
        research: { name: 'Turing', researchedAt: iso(f.clock.t - 2 * DAY), forJob: { id: a, company: 'Turing', companySource: 'client', via: ['Ladders'], url: 'https://a.com/j/1', status: summary(a).status, archived: false, title: 'Eng', history: expect.any(Array) }, own: false, summaries: null, facts },
        refreshing: false,
      });
    });
    it('F2: a record another job found under its poster\'s name carries that job\'s poster source and chain', () => {
      const a = job(ladders, found('Ladders Inc'), 2 * DAY, 'https://a.com/j/1');
      const b = job({ ...ladders, positionTitle: 'Staff Eng' }, hit('Ladders Inc'), DAY, 'https://b.com/j/2');
      expect(section(b)?.research).toMatchObject({ forJob: { id: a, company: 'Ladders Inc', companySource: 'poster', via: ['Ladders'], url: 'https://a.com/j/1', title: 'Eng' }, own: false });
    });
    it('n6: the other job carries its status, and archived once it is archived', () => {
      const a = job(ladders, found(), 2 * DAY, 'https://a.com/j/1');
      const b = job({ ...ladders, positionTitle: 'Staff Eng' }, hit(), DAY, 'https://b.com/j/2');
      expect(section(b)?.research?.forJob).toMatchObject({ id: a, status: summary(a).status, archived: false });
      f.handle.db.update(jobs).set({ archivedAt: new Date(f.clock.t) }).where(eq(jobs.id, a)).run();
      expect(section(b)?.research?.forJob).toMatchObject({ id: a, archived: true });
    });
    it("a record another job refreshed after this job's read is still not own", () => {
      const a = job(ladders, found(), 2 * DAY, 'https://a.com/j/1');
      const b = job({ ...ladders, positionTitle: 'Staff Eng' }, hit(), 2 * DAY, 'https://b.com/j/2');
      seedRun(f, { jobId: a, kind: 'research', state: 'done', output: found(), intent: 'refresh' });
      expect(section(b)?.research).toMatchObject({ researchedAt: iso(f.clock.t), forJob: { id: a }, own: false });
    });
    it('own research from before a re-read is not own', () => {
      const id = job(ladders, found());
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: ladders });
      expect(section(id)?.research).toMatchObject({ own: false, forJob: null });
    });
    it('old research is old and own, with its facts, dated by its finishedAt; a legacy parse has no chain', () => {
      const id = job(legacy, old, 40 * DAY);
      expect(section(id)).toEqual({
        client: null, sinceRead: true, refreshing: false,
        research: { name: 'Acme Corp', researchedAt: iso(f.clock.t - 40 * DAY), keptUntil: iso(f.clock.t - 10 * DAY), stale: true, forJob: null, own: true, old: true, summaries: null, facts },
        pay: null,
      });
    });
    it('stale and keptUntil follow the server clock: stale from the instant the research expires, as the stale guard refreshes', () => {
      const at = job(ladders, found(), RESEARCH_TTL_DAYS * DAY, 'https://a.com/j/1');
      const before = job(ladders, found('Datadog'), RESEARCH_TTL_DAYS * DAY - 1, 'https://b.com/j/2');
      expect(section(at)?.research).toMatchObject({ keptUntil: iso(f.clock.t), stale: true });
      expect(section(before)?.research).toMatchObject({ keptUntil: iso(f.clock.t + 1), stale: false });
    });
    it("old research on a job whose read became unreadable is named by the link's host", () => {
      const id = job(legacy, old);
      f.handle.sqlite.prepare("UPDATE runs SET output_json = '{bad' WHERE kind = 'read'").run();
      expect(section(id)?.research).toMatchObject({ name: 'a.com', old: true });
    });
    it('no client found: searchedAt is that run\'s finishedAt, with its why and no research', () => {
      const id = job(ladders, none, 3 * DAY);
      expect(section(id)).toEqual({
        client: null, sinceRead: true, why: 'Nobody says.', searchedAt: iso(f.clock.t - 3 * DAY), research: null, pay: null, refreshing: false,
      });
      expect(section(job(ladders, found(), DAY, 'https://b.com/j/2'))?.searchedAt).toBeUndefined();
    });
    it('refreshing only while a research run with intent refresh is live', () => {
      const id = job(ladders, found());
      seedRun(f, { jobId: id, kind: 'research', state: 'running' });
      expect(section(id)?.refreshing).toBe(false);
      f.handle.sqlite.prepare("UPDATE runs SET state = 'superseded' WHERE state = 'running'").run();
      for (const state of ['queued', 'running']) {
        seedRun(f, { jobId: id, kind: 'research', state, intent: 'refresh' });
        expect(section(id)?.refreshing).toBe(true);
        f.handle.sqlite.prepare("UPDATE runs SET state = 'superseded' WHERE state = ?").run(state);
        expect(section(id)?.refreshing).toBe(false);
      }
    });
    describe('company insights: summaries, this job\'s outside pay, the post band', () => {
      const SUMM = { overview: 'O', about: null, culture: 'C', career: null, worklife: null, leadership: null, outlook: null, other: null };
      const fig = (figure: string) => ({ source: 'Levels', title: 'Engineer', figure, shape: 'point', low: null, high: null, basis: 'base', asOf: '2026-01', url: null });
      const withPay = (title: string | null = 'Engineer') => ({ ...found(), summaries: SUMM, pay: [fig('$1'), fig('$2')], paySummary: 'PS', payTitle: title });
      it('a new run carries summaries, the pay figures, summary and title, dated by the run', () => {
        const id = job(ladders, withPay(), 2 * DAY);
        expect(section(id)).toMatchObject({ research: { summaries: SUMM }, pay: { summary: 'PS', error: null, title: 'Engineer', checkedAt: iso(f.clock.t - 2 * DAY) } });
        expect(section(id)?.pay?.figures).toHaveLength(2);
      });
      it('a pre-insights record has no summaries and no pay', () => {
        const id = job(ladders, found());
        expect(section(id)).toMatchObject({ research: { summaries: null }, pay: null });
      });
      it('a junk summaries value reads null', () => {
        expect(section(job(ladders, { ...found(), summaries: 7 }))?.research?.summaries).toBeNull();
      });
      it('a pay error alone makes the pay block, with no figures', () => {
        const id = job(ladders, { ...found(), pay: null, payError: 'ai_timeout' });
        expect(section(id)?.pay).toEqual({ figures: [], summary: null, error: 'ai_timeout', title: null, checkedAt: iso(f.clock.t - DAY) });
      });
      it('a stored run with pay null and no payError has no pay block', () => {
        expect(section(job(ladders, { ...found(), pay: null }))?.pay).toBeNull();
      });
      it('an empty pay list is still a pay block (checked, nothing found)', () => {
        expect(section(job(ladders, { ...found(), pay: [], paySummary: null, payTitle: 'Engineer' }))?.pay).toMatchObject({ figures: [], title: 'Engineer' });
      });
      it('reuse job B: research is the company record\'s, pay is B\'s own run', () => {
        const a = job(ladders, { ...found(), summaries: SUMM, pay: [fig('$A')], payTitle: 'A title' }, 2 * DAY, 'https://a.com/j/1');
        const b = job({ ...ladders, positionTitle: 'Staff Eng' }, { ...hit(), pay: [fig('$B1'), fig('$B2')], paySummary: 'B', payTitle: 'Staff Eng' }, DAY, 'https://b.com/j/2');
        const v = section(b)!;
        expect(v.research).toMatchObject({ own: false, forJob: { id: a }, summaries: SUMM });
        expect(v.pay).toMatchObject({ title: 'Staff Eng', summary: 'B', checkedAt: iso(f.clock.t - DAY) });
        expect(v.pay?.figures.map((x) => x.figure)).toEqual(['$B1', '$B2']);
      });
      it('reuse job B: a company record with no pay (a pre-insights record from job A) does not hide B\'s own pay', () => {
        job(ladders, { ...found(), summaries: SUMM }, 2 * DAY, 'https://a.com/j/1');
        const b = job({ ...ladders, positionTitle: 'Staff Eng' }, { ...hit(), pay: [fig('$B1')], paySummary: 'B', payTitle: 'Staff Eng' }, DAY, 'https://b.com/j/2');
        const v = section(b)!;
        expect(v.research).toMatchObject({ own: false });
        expect(v.pay).toMatchObject({ title: 'Staff Eng', summary: 'B' });
        expect(v.pay?.figures.map((x) => x.figure)).toEqual(['$B1']);
      });
      it('stale title: after a re-read with no research since, pay keeps the old title and chat gets no outside pay', () => {
        const id = job({ ...ladders, positionTitle: 'Old' }, withPay('Old'), 2 * DAY);
        expect(chatJobOf(f.svc.detail(id)).outsidePay).toHaveLength(2);
        seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { ...ladders, positionTitle: 'New' } });
        const d = f.svc.detail(id);
        expect(d.companyResearch).toMatchObject({ sinceRead: false, pay: { title: 'Old' } });
        expect(chatJobOf(d).outsidePay).toBeNull();
      });
      it('outsidePay maps title, source, figure and asOf only; no pay block is null', () => {
        expect(chatJobOf(f.svc.detail(job(ladders, withPay()))).outsidePay).toEqual([{ title: 'Engineer', source: 'Levels', figure: '$1', asOf: '2026-01' }, { title: 'Engineer', source: 'Levels', figure: '$2', asOf: '2026-01' }]);
        expect(chatJobOf(f.svc.detail(job(ladders, found(), DAY, 'https://b.com/j/2'))).outsidePay).toBeNull();
      });
      it('postRange is the card band as numbers; null when the card shows the text', () => {
        const rng = (salary: string | null) => f.svc.detail(job({ ...ladders, salary }, undefined, DAY, `https://c.com/${Math.random()}`)).postRange;
        expect(rng('$185K - $260K')).toEqual({ low: 185000, high: 260000 });
        expect(rng('Competitive + equity')).toBeNull();
        expect(rng(null)).toBeNull();
      });
      it('postRange reads the Home city band', () => {
        f.handle.db.update(profile).set({ homeCity: 'Austin, TX' }).where(eq(profile.id, 1)).run();
        const id = job({ ...ladders, salary: '$180K-$220K (NYC/SF); $160K-$200K (other US)' });
        expect(f.svc.detail(id).postRange).toEqual({ low: 160000, high: 200000 });
      });
    });
    describe('I12 refreshError', () => {
      const fail = (id: number) =>
        seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown', error: 'boom\nstack', intent: 'refresh', finishedAt: f.clock.t - 1000 });
      it.each([
        ['own record', found()],
        ['a record reused from another job', hit()],
        ['old shape', old],
      ])('a covered failure sets it: %s', (_l, output) => {
        if (output === old) job(legacy, found(), DAY, 'https://z.com/j/9'); // unrelated record on another job
        else job({ ...ladders, positionTitle: 'Other' }, found(), 2 * DAY, 'https://z.com/j/9');
        const id = job(output === old ? legacy : ladders, output);
        fail(id);
        expect(section(id)?.refreshError).toEqual({ message: 'boom', at: iso(f.clock.t - 1000) });
        expect(section(id)?.research).not.toBeNull();
      });
      it("with no stored error text or finish time: the kind's message, at the run's creation", () => {
        const id = job(ladders, found());
        seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'unknown', intent: 'refresh' });
        expect(section(id)?.refreshError).toEqual({ message: 'Something went wrong.', at: iso(f.clock.t) });
      });
      it('not after a re-read with no research since', () => {
        const id = job(ladders, found());
        fail(id);
        seedRun(f, { jobId: id, kind: 'read', state: 'done', output: ladders });
        expect(section(id)?.refreshError).toBeUndefined();
        expect(summary(id).error).toMatchObject({ run: 'research', message: 'boom' });
      });
    });
  });

  describe('I17 auto-dismiss after a research refresh', () => {
    const refreshed = (url: string, intent?: 'refresh') => {
      const id = job(ladders, found(), DAY, url);
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: hit(), intent });
      return id;
    };
    /** A score run finishing, as the queue does it: the run is done before the hook runs. */
    const scored = (id: number, score: number) => {
      seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { score, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] } });
      f.scoreDone(id, score);
    };
    it('a rescore after the refresh\'s own score (a profile edit) gets the plain note and is listed as no refresh', () => {
      line(true, 7);
      const id = refreshed('https://a.com/j/1', 'refresh');
      scored(id, 8);
      expect(status(id).status).toBe('ingested');
      scored(id, 6.5);
      expect(status(id).status).toBe('done');
      expect(f.svc.detail(id).timeline.at(-1)?.note).toBe(autoDismissNote(6.5, 7));
      expect(f.svc.list().rejected).toMatchObject([{ jobId: id, refresh: false }]);
    });
    it('a score from before the refresh does not count: the first score after it gets the refresh note', () => {
      line(true, 7);
      const id = job(ladders, found());
      scored(id, 8);
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: hit(), intent: 'refresh' });
      scored(id, 6.5);
      expect(f.svc.detail(id).timeline.at(-1)?.note).toBe(autoDismissAfterRefreshNote(6.5, 7));
      expect(f.svc.list().rejected).toMatchObject([{ jobId: id, refresh: true }]);
    });
    it('a refresh then a low score: Done with the refresh note, listed as a refresh; a plain score keeps the old note, listed as none (2-job fixture)', () => {
      line(true, 7);
      const a = refreshed('https://a.com/j/1', 'refresh');
      const b = refreshed('https://b.com/j/2');
      scored(a, 6.5);
      scored(b, 6.5);
      expect(status(a).status).toBe('done');
      expect(status(b).status).toBe('done');
      expect(f.svc.detail(a).timeline.at(-1)?.note).toBe('Auto-dismissed after a research refresh: fit score 6.5 is below your line of 7.');
      expect(f.svc.detail(b).timeline.at(-1)?.note).toBe(autoDismissNote(6.5, 7));
      const ev = allEvents(a).at(-1)!;
      const at = ev.at.toISOString();
      expect(f.svc.list().rejected).toEqual([
        { eventId: allEvents(b).at(-1)?.id, jobId: b, score: 6.5, below: 7, refresh: false, at },
        { eventId: ev.id, jobId: a, score: 6.5, below: 7, refresh: true, at },
      ]);
    });
    it('a refresh from before a re-read is not this score\'s research: the old note', () => {
      line(true, 7);
      const id = refreshed('https://a.com/j/1', 'refresh');
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: ladders });
      scored(id, 6.5);
      expect(f.svc.detail(id).timeline.at(-1)?.note).toBe(autoDismissNote(6.5, 7));
      expect(f.svc.list().rejected).toMatchObject([{ jobId: id, refresh: false }]);
    });
    it('moved back out of Done: no longer listed', () => {
      line(true, 7);
      const id = refreshed('https://a.com/j/1', 'refresh');
      scored(id, 6.5);
      expect(f.svc.list().rejected).toHaveLength(1);
      f.svc.setStatus(id, 'applied', 'user');
      expect(status(id).status).toBe('applied');
      expect(f.svc.list().rejected).toEqual([]);
    });
    it('dismissed twice: listed once, by the newest event', () => {
      line(true, 7);
      const id = refreshed('https://a.com/j/1', 'refresh');
      scored(id, 6.5);
      // The job went back to the Inbox (no user move does that) and a second refresh dismissed it again.
      const first = allEvents(id).at(-1)!;
      f.handle.db.insert(statusEvents).values({ jobId: id, fromStatus: 'done', toStatus: 'ingested', at: first.at }).run();
      f.handle.db.insert(statusEvents).values({ jobId: id, fromStatus: 'ingested', toStatus: 'done', outcome: first.outcome, note: first.note?.replace('6.5', '6.0'), refreshScore: 6, refreshBelow: 7, dismissScore: 6, dismissBelow: 7, at: first.at }).run();
      const ev = allEvents(id).at(-1)!;
      expect(f.svc.list().rejected).toMatchObject([{ eventId: ev.id, score: 6, refresh: true }]);
    });
    it('a client not named is listed; the job summary carries the posters, so the card can say "Client not named · via Ladders"', () => {
      line(true, 7);
      const id = job(ladders, found(), DAY);
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: none, intent: 'refresh' });
      scored(id, 6.5);
      const d = f.svc.list();
      expect(d.rejected).toMatchObject([{ jobId: id, refresh: true }]);
      expect(d.jobs.find((j) => j.id === id)).toMatchObject({ company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders'] });
    });
    it('is listed past 14 days: no time bound', () => {
      line(true, 7);
      const id = refreshed('https://a.com/j/1', 'refresh');
      scored(id, 6.5);
      f.clock.t += 14 * DAY + 1;
      expect(f.svc.list().rejected).toMatchObject([{ jobId: id, refresh: true }]);
    });
    it('the listed score is the stored one and the note is display text only: a stored score of 6.449 lists as 6.449', () => {
      line(true, 7);
      const id = refreshed('https://a.com/j/1', 'refresh');
      scored(id, 6.449);
      expect(f.svc.list().rejected).toMatchObject([{ jobId: id, score: 6.449, below: 7 }]);
    });
    it.each(['refresh_score', 'refresh_below'])('an event with %s null is listed as no refresh only when refresh_score is (2-job fixture)', (col) => {
      line(true, 7);
      const a = refreshed('https://a.com/j/1', 'refresh');
      const b = refreshed('https://b.com/j/2', 'refresh');
      scored(a, 6.5);
      scored(b, 6.5);
      f.handle.sqlite.prepare(`UPDATE status_events SET ${col} = NULL WHERE job_id = ?`).run(a);
      expect(f.svc.list().rejected.map((x) => [x.jobId, x.refresh])).toEqual([[b, true], [a, col === 'refresh_below']]);
    });
    it('a job whose read became unreadable is still listed', () => {
      line(true, 7);
      const id = refreshed('https://a.com/j/1', 'refresh');
      scored(id, 6.5);
      f.handle.sqlite.prepare("UPDATE runs SET output_json = '{bad' WHERE kind = 'read'").run();
      expect(f.svc.list().rejected).toMatchObject([{ jobId: id }]);
    });
    it.each([
      'Auto-dismissed after a research refresh: I gave up.',
      'Auto-dismissed after a research refresh: fit score 6.5 is below your line of 7. Not for me anyway.',
      'Note: Auto-dismissed after a research refresh: fit score 6.5 is below your line of 7.',
      'Auto-dismissed after a research refresh: fit score 6.5 is below your line of 7.', // the exact wording, typed by a user
    ])('a user note that only looks like it is not listed: %j', (note) => {
      const id = job(ladders, found());
      f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', note });
      expect(f.svc.list().rejected).toEqual([]);
    });
  });
});

describe('byHand', () => {
  it('a job from create is not by hand', () => {
    f.svc.create(['https://a.com/1'], false);
    expect(f.svc.list().jobs[0].byHand).toBe(false);
  });
});

describe('markViewed', () => {
  const viewedAt = (id: number) => status(id).viewedAt?.getTime() ?? null;
  it('a created job is new; markViewed clears it once and keeps the first time', () => {
    const [a, b] = f.svc.create(['https://a.com/1', 'https://a.com/2'], false).created.map((c) => c.id);
    expect(f.svc.list().jobs.map((j) => j.isNew)).toEqual([true, true]);
    expect(f.svc.markViewed([a])).toEqual({ marked: 1 });
    expect(Object.fromEntries(f.svc.list().jobs.map((j) => [j.id, j.isNew]))).toEqual({ [a]: false, [b]: true });
    const first = viewedAt(a);
    expect(first).toBe(f.clock.t);
    f.clock.t += 60_000;
    expect(f.svc.markViewed([a, 999])).toEqual({ marked: 0 });
    expect(viewedAt(a)).toBe(first);
  });

  it('markViewed writes viewed_at only', () => {
    const id = mk();
    const before = { ...status(id) };
    f.clock.t += 60_000;
    f.svc.markViewed([id]);
    expect({ ...status(id), viewedAt: null }).toEqual({ ...before, viewedAt: null });
    expect(status(id).viewedAt).not.toBeNull();
  });
});

describe('other posts of a job (backlog 85)', () => {
  const addPost = (jobId: number, urlKey: string, o: Partial<typeof jobPosts.$inferInsert> = {}) =>
    f.handle.db.insert(jobPosts).values({ jobId, url: `https://${urlKey}`, urlKey, site: 'Board', employer: false, confidence: 90, createdAt: new Date(), ...o }).run();

  it("createManual on a known post answers with that job, sameLink false; anyway saves it; a job's own link wins (I8)", () => {
    const owner = mk();
    const url = 'https://known.com/j/1';
    addPost(owner, (urlKey(url) as { key: string }).key);
    const typed = { company: 'Zed', title: 'Zed role', url };
    expect(f.svc.createManual(typed)).toMatchObject({ duplicate: { id: owner }, sameLink: false });
    expect(f.handle.db.select().from(jobs).all()).toHaveLength(1);
    const saved = f.svc.createManual({ ...typed, anyway: true });
    expect(saved).toMatchObject({ created: {} });
    expect(f.svc.createManual(typed)).toMatchObject({ duplicate: { id: (saved as { created: { id: number } }).created.id }, sameLink: true });
  });

  it('createManual saves a link whose only post was removed', () => {
    const url = 'https://known.com/j/1';
    addPost(mk(), (urlKey(url) as { key: string }).key, { removedAt: new Date(), removedBy: 'person' });
    expect(f.svc.createManual({ company: 'Zed', title: 'Zed role', url })).toMatchObject({ created: {} });
  });

  it('detail sends otherPosts', () => {
    const id = mk();
    addPost(id, 'b.com/1');
    addPost(id, 'a.com/1', { site: 'Acme', employer: true });
    addPost(id, 'c.com/1', { removedAt: new Date(), removedBy: 'person' });
    f.handle.db.insert(runs).values({ jobId: id, kind: 'posts', state: 'done', createdAt: new Date(), finishedAt: new Date(5000) }).run();
    expect(f.svc.detail(id).otherPosts).toMatchObject({ state: 'done', searchedAt: new Date(5000).toISOString(), items: [{ urlKey: 'a.com/1' }, { urlKey: 'b.com/1' }] });
    expect(f.svc.detail(id).otherPosts!.items).toHaveLength(2);
  });

  it('matchedBy is post only when the newest match names the flagged job as a known post; no date, no knownPostAt', () => {
    const [A, B] = [mk('https://a.com/j/1'), mk('https://a.com/j/2')];
    const C = mk('https://a.com/j/3');
    f.handle.db.insert(runs).values({ jobId: C, kind: 'read', state: 'done', createdAt: new Date() }).run();
    f.handle.db.insert(runs).values({ jobId: C, kind: 'match', state: 'done', createdAt: new Date(), outputJson: JSON.stringify({ copyOf: A, checked: [A], failed: false, confidence: 82, reason: 'r', knownPost: { urlKey: 'k' } }) }).run();
    f.handle.db.update(jobs).set({ duplicateOf: A }).where(eq(jobs.id, C)).run();
    const d = f.svc.detail(C);
    expect([d.matchedBy, d.matchConfidence, 'knownPostAt' in d, 'matchReason' in d]).toEqual(['post', 82, false, false]);
    f.handle.db.update(jobs).set({ duplicateOf: B }).where(eq(jobs.id, C)).run();
    expect(f.svc.detail(C).matchedBy).toBe('title');
  });
});

describe('createManual', () => {
  const base = { company: 'Linear', title: 'Senior Product Engineer', location: 'North America', workMode: 'Remote' as const };
  const made = (r: ReturnType<typeof f.svc.createManual>) => ('created' in r ? r.created.id : expect.unreachable('no job was created'));
  const runsOf = (id: number) => f.handle.db.select().from(runs).where(eq(runs.jobId, id)).all();
  const summary = (id: number) => f.svc.list().jobs.find((j) => j.id === id)!;

  it('a hand job numbers the steps that run: its read happened when typed in, so Score it starts at step 1 of 3', () => {
    const id = made(f.svc.createManual(base));
    seedRun(f, { jobId: id, kind: 'screen', state: 'running' });
    expect(summary(id).progress).toMatchObject({ step: 2, at: 1, of: 3 });
    const link = made(f.svc.createManual({ ...base, company: 'Other', title: 'Other role' }));
    seedRun(f, { jobId: link, kind: 'read', state: 'running' });
    expect(summary(link).progress).not.toHaveProperty('of'); // a read that runs counts: 4 steps
  });

  it('saves without enqueuing (I1)', () => {
    const id = made(f.svc.createManual(base));
    expect(f.calls).toEqual([]);
    expect(runsOf(id).map((r) => ({ kind: r.kind, state: r.state }))).toEqual([{ kind: 'read', state: 'done' }]);
    expect(status(id)).toMatchObject({ status: 'ingested', byHand: true, viewedAt: null });
    expect(allEvents(id)).toMatchObject([{ fromStatus: null, toStatus: 'ingested' }]);
    expect(summary(id)).toMatchObject({ company: 'Linear', title: 'Senior Product Engineer', location: 'North America', workMode: 'Remote', isNew: true, score: null, byHand: true });
  });

  it('typed salary is short (I9)', () => {
    const id = made(f.svc.createManual({ ...base, salary: 'USD $127,800.00 - USD $339,000.00 /Yr' }));
    expect(summary(id)).toMatchObject({ salaryShort: '$128K/yr - $339K/yr', salary: 'USD $127,800.00 - USD $339,000.00 /Yr' });
  });

  it('blank optional fields read as Not listed', () => {
    const id = made(f.svc.createManual({ company: 'Linear', title: 'Engineer', location: '', salary: '' }));
    expect(summary(id)).toMatchObject({ location: copy.notListed, salary: copy.notListed });
    expect(JSON.parse(runsOf(id)[0].outputJson!)).toMatchObject({ description: '', location: null, salary: null });
  });

  it('stores notes, and null for blank notes', () => {
    expect(status(made(f.svc.createManual({ ...base, notes: 'call Sam' }))).notes).toBe('call Sam');
    expect(status(made(f.svc.createManual({ ...base, title: 'Other', notes: '' }))).notes).toBeNull();
  });

  it('rolls back whole (I2)', () => {
    // The run insert itself fails, after the job and event rows went in: only the transaction removes them.
    f.handle.sqlite.exec("create trigger boom before insert on runs begin select raise(abort, 'boom'); end");
    expect(() => f.svc.createManual(base)).toThrow();
    expect(f.handle.db.select().from(jobs).all()).toEqual([]);
    expect(f.handle.db.select().from(statusEvents).all()).toEqual([]);
  });

  it('its Undo takes only a job typed by hand, however alike another looks', () => {
    const id = made(f.svc.createManual(base));
    f.handle.db.update(jobs).set({ byHand: false }).where(eq(jobs.id, id)).run();
    expect(() => f.svc.undoManual(id)).toThrow('so it stays');
    expect(status(id)).toBeTruthy();
  });

  it('undoManual refuses a hand job the person linked a page to', () => {
    const id = made(f.svc.createManual(base));
    f.handle.db.insert(jobPosts).values({ jobId: id, url: 'https://c.com/j/1', urlKey: 'https://c.com/j/1', site: 'c', confidence: 100, createdAt: new Date(f.clock.t), linkedAt: new Date(f.clock.t) }).run();
    expect(() => f.svc.undoManual(id)).toThrow('so it stays');
  });

  it('undoManual refuses a hand job some answer names by other_id', () => {
    const id = made(f.svc.createManual(base));
    const near = made(f.svc.createManual({ ...base, title: 'Designer' }));
    const asked = f.svc.create(['https://c.com/j/1'], false).created[0].id;
    const run = f.handle.db.insert(runs).values({ jobId: asked, kind: 'match', state: 'done', createdAt: new Date(f.clock.t) }).returning().get();
    f.handle.db.insert(duplicateAnswers).values({ jobId: asked, runId: run.id, otherId: id, same: false, at: new Date(f.clock.t) }).run();
    expect(() => f.svc.undoManual(id)).toThrow(new BadRequestException('This job has changed since you saved it, so it stays.'));
    expect(status(id)).toBeTruthy();
    f.svc.undoManual(near); // one no answer names still goes
  });

  it('its Undo refuses, in words, once a skill match row stands on the job', () => {
    const id = made(f.svc.createManual(base));
    f.handle.db.insert(skillMatches).values({ jobId: id }).run();
    expect(() => f.svc.undoManual(id)).toThrow('so it stays');
    expect(status(id)).toBeTruthy();
  });

  it.each([
    ['being made or reviewed', () => ({ table: resumeDrafts, row: {} })],
    ['approved', () => ({ table: resumes, row: { approvedJson: '{}', approvedText: '', approvedPdf: Buffer.from(''), approvedHash: '', approvedAt: new Date(1) } })],
  ])('its Undo refuses while a resume for the job is %s (J15)', (_, make) => {
    const id = made(f.svc.createManual(base));
    const { table, row } = make();
    f.handle.db.insert(table).values({ ...row, jobId: id, updatedAt: new Date(1) } as never).run();
    expect(() => f.svc.undoManual(id)).toThrow('so it stays');
    expect(status(id)).toBeTruthy();
  });

  it('its Undo takes the mark of a deleted resume with it (backlog 251)', () => {
    const id = made(f.svc.createManual(base));
    f.handle.db.insert(resumeDrafts).values({ jobId: id, state: 'deleted', updatedAt: new Date(1) }).run();
    f.svc.undoManual(id);
    expect([status(id), f.handle.db.select().from(resumeDrafts).all()]).toEqual([undefined, []]);
  });

  it('its Undo refuses, in words, once the job has an Apply for me run, a removed one too', () => {
    const id = made(f.svc.createManual(base));
    f.handle.db.insert(applyRuns).values({ jobId: id, state: 'closed', createdAt: new Date(f.clock.t) }).run();
    expect(() => f.svc.undoManual(id)).toThrow('so it stays');
    expect(status(id)).toBeTruthy();
  });
  it('its Undo ends with the Undo window', () => {
    const id = made(f.svc.createManual(base));
    f.handle.db.update(jobs).set({ createdAt: new Date(0) }).where(eq(jobs.id, id)).run();
    expect(() => f.svc.undoManual(id)).toThrow('Too late to undo that.');
    expect(status(id)).toBeTruthy();
  });

  it('its Undo keeps 60 s, not the 10 minutes a move has', () => {
    const id = made(f.svc.createManual(base));
    f.handle.db.update(jobs).set({ createdAt: new Date(f.clock.t - 61_000) }).where(eq(jobs.id, id)).run();
    expect(() => f.svc.undoManual(id)).toThrow('Too late to undo that.');
  });

  it('no link gets a #hand: key (I5)', () => {
    const a = made(f.svc.createManual(base));
    const b = made(f.svc.createManual({ ...base, title: 'Designer' }));
    expect(status(a).url).toBe('');
    expect(status(a).urlKey).toMatch(/^#hand:[0-9a-f-]{36}$/);
    expect(status(b).urlKey).not.toBe(status(a).urlKey);
  });

  it('a link is saved canonical', () => {
    const id = made(f.svc.createManual({ ...base, url: 'https://www.a.com/j/1' }));
    expect(status(id)).toMatchObject({ url: 'https://www.a.com/j/1', urlKey: 'a.com/j/1' });
    expect(status(id)).toMatchObject({ urlKey: expect.not.stringMatching(/^#/) });
  });

  it('a link whose canonical form differs is stored canonical', () => {
    const id = made(f.svc.createManual({ ...base, url: 'https://www.linkedin.com/jobs/view/1' }));
    expect(status(id).url).toBe('https://www.linkedin.com/jobs/view/1/');
  });

  it('hostile names are stored and listed as typed', () => {
    const company = '-Acme [x] $HOME | *\nCo';
    const title = '- Lead *dev* | $PATH [a]\nb';
    const id = made(f.svc.createManual({ company, title }));
    expect(summary(id)).toMatchObject({ company, title });
    expect(JSON.parse(runsOf(id)[0].outputJson!)).toMatchObject({ companyName: company, positionTitle: title });
  });

  it('a company with a tail lists and shows as typed, and its bare name is still a duplicate', () => {
    const id = made(f.svc.createManual({ company: 'Acme (Europe)', title: 'Designer' }));
    expect(summary(id).company).toBe('Acme (Europe)');
    expect(f.svc.detail(id).company).toBe('Acme (Europe)');
    expect(f.svc.createManual({ company: 'acme', title: 'Designer' })).toMatchObject({ duplicate: { id } });
  });

  describe('a typed placeholder company stays as typed after research names no client', () => {
    const notNamed = { client: null, why: 'no name' };
    it('the card, the detail and the learning name list (cardCompany) read the typed name', () => {
      const id = made(f.svc.createManual({ company: 'Confidential', title: 'Designer' }));
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: notNamed });
      expect(summary(id)).toMatchObject({ company: 'Confidential', companySource: 'post' });
      expect(f.svc.detail(id).company).toBe('Confidential');
      expect(cardCompany(runsOf(id).sort((a, b) => a.id - b.id), true)).toBe('Confidential');      // A job flagged as its copy names it the same way (jobRef).
      const copyOf = f.svc.create(['https://a.com/j/3'], false).created[0].id;
      seedRun(f, { jobId: copyOf, kind: 'read', state: 'done', output: { companyName: 'Confidential', positionTitle: 'Designer', postedBy: [], employer: null } });
      f.handle.db.update(jobs).set({ duplicateOf: id }).where(eq(jobs.id, copyOf)).run();
      expect(summary(copyOf).duplicateOf).toMatchObject({ id, company: 'Confidential', companySource: 'post' });
    });
    it('a linked job with the same read, and a hand job re-read from its link, still read Client not named', () => {
      const read = { companyName: 'Confidential', positionTitle: 'Designer', location: null, workMode: null, salary: null, technologies: [], description: '', benefits: [], companyClaims: [], postedBy: [], employer: null };
      const linked = f.svc.create(['https://a.com/j/5'], false).created[0].id;
      seedRun(f, { jobId: linked, kind: 'read', state: 'done', output: read });
      seedRun(f, { jobId: linked, kind: 'research', state: 'done', output: notNamed });
      expect(summary(linked)).toMatchObject({ company: copy.clientNotNamed, companySource: 'notNamed' });
      const hand = made(f.svc.createManual({ company: 'Confidential', title: 'Designer', url: 'https://a.com/j/4', anyway: true }));
      seedRun(f, { jobId: hand, kind: 'read', state: 'done', output: read });
      seedRun(f, { jobId: hand, kind: 'research', state: 'done', output: notNamed });
      expect(summary(hand)).toMatchObject({ company: copy.clientNotNamed, companySource: 'notNamed' });
      expect(cardCompany(runsOf(hand).sort((a, b) => a.id - b.id), true)).toBe(copy.clientNotNamed);
    });
  });

  it('invalid link', () => {
    expect(() => f.svc.createManual({ ...base, url: 'nope' })).toThrow(new BadRequestException('Not a job link'));
    expect(f.handle.db.select().from(jobs).all()).toEqual([]);
  });

  describe('duplicates (I3)', () => {
    const typedRole = { company: 'linear inc', title: 'senior  product engineer' };
    let first: number;
    beforeEach(() => {
      first = made(f.svc.createManual(base));
    });
    const count = () => f.handle.db.select().from(jobs).all().length;

    it('names the same role and inserts nothing', () => {
      expect(f.svc.createManual(typedRole)).toMatchObject({ duplicate: { id: first }, sameLink: false });
      expect(count()).toBe(1);
    });
    it('also when the other job is Done or archived', () => {
      f.svc.setStatus(first, 'applied', 'user');
      f.svc.setStatus(first, 'done', 'user', { outcome: 'Abandoned' });
      expect(f.svc.createManual(typedRole)).toMatchObject({ duplicate: { id: first } });
      f.svc.patch(first, { archived: true });
      expect(f.svc.createManual(typedRole)).toMatchObject({ duplicate: { id: first } });
      expect(count()).toBe(1);
    });
    it('anyway saves it', () => {
      expect(f.svc.createManual({ ...typedRole, anyway: true })).toMatchObject({ created: {} });
      expect(count()).toBe(2);
    });
    it('a client override keys the pasted job', () => {
      const id = f.svc.create(['https://a.com/j/9'], false).created[0].id;
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'Ladders', positionTitle: 'Staff Designer', location: null, workMode: null, salary: null, technologies: [], description: '', benefits: [], companyClaims: [], postedBy: [{ name: 'Ladders', role: 'job board' }] } });
      f.handle.db.update(jobs).set({ clientOverride: 'Acme' }).where(eq(jobs.id, id)).run();
      expect(f.svc.createManual({ company: 'Acme', title: 'Staff Designer' })).toMatchObject({ duplicate: { id } });
      expect(f.svc.createManual({ company: 'Ladders', title: 'Staff Designer' })).toMatchObject({ created: {} });
    });
    it('a client found by research since the read keys the job', () => {
      const id = f.svc.create(['https://a.com/j/7'], false).created[0].id;
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'Ladders', positionTitle: 'Staff Designer', location: null, workMode: null, salary: null, technologies: [], description: '', benefits: [], companyClaims: [], postedBy: [{ name: 'Ladders', kind: 'aggregator' }] } });
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { client: { name: 'Acme Corp', how: 'search' }, companyKey: 'acme corp' } });
      expect(f.svc.createManual({ company: 'Acme Corp', title: 'Staff Designer' })).toMatchObject({ duplicate: { id } });
      expect(f.svc.createManual({ company: 'Ladders', title: 'Staff Designer' })).toMatchObject({ created: {} });
    });
    it('research from before a re-read keys nothing; research since the re-read does', () => {
      const read = { companyName: 'Ladders', positionTitle: 'Staff Designer', location: null, workMode: null, salary: null, technologies: [], description: '', benefits: [], companyClaims: [], postedBy: [{ name: 'Ladders', kind: 'aggregator' }] };
      const id = f.svc.create(['https://a.com/j/6'], false).created[0].id;
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: read });
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { client: { name: 'Acme Corp', how: 'search' }, companyKey: 'acme corp' } });
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: read });
      expect(f.svc.createManual({ company: 'Acme Corp', title: 'Staff Designer' })).toMatchObject({ created: {} });
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { client: { name: 'Initech', how: 'search' }, companyKey: 'initech' } });
      expect(f.svc.createManual({ company: 'Initech', title: 'Staff Designer' })).toMatchObject({ duplicate: { id } });
    });
    it('a placeholder company never matches', () => {
      made(f.svc.createManual({ company: 'Confidential', title: 'Designer' }));
      expect(f.svc.createManual({ company: 'Stealth startup', title: 'Designer' })).toMatchObject({ created: {} });
      expect(f.svc.createManual({ company: 'Confidential', title: 'Designer' })).toMatchObject({ created: {} });
    });
    it('names the open match over an older archived one', () => {
      f.svc.patch(first, { archived: true });
      const open = made(f.svc.createManual({ ...base, anyway: true }));
      f.svc.setStatus(open, 'applied', 'user');
      f.svc.setStatus(open, 'done', 'user', { outcome: 'Abandoned' });
      expect(f.svc.createManual(typedRole)).toMatchObject({ duplicate: { id: open } });
    });
    it('names the older job when its read finished after a newer job\'s', () => {
      const role = { companyName: 'Acme', positionTitle: 'Staff Designer', location: null, workMode: null, salary: null, technologies: [], description: '', benefits: [], companyClaims: [], postedBy: [] };
      const a = f.svc.create(['https://a.com/j/21'], false).created[0].id;
      const b = f.svc.create(['https://a.com/j/22'], false).created[0].id;
      seedRun(f, { jobId: a, kind: 'read', state: 'failed' });
      seedRun(f, { jobId: b, kind: 'read', state: 'done', output: role });
      seedRun(f, { jobId: a, kind: 'read', state: 'done', output: role }); // a re-read, so a's first done read is after b's
      expect(a).toBeLessThan(b);
      expect(f.svc.createManual({ company: 'Acme', title: 'Staff Designer' })).toMatchObject({ duplicate: { id: a } });
    });
    it('a done read followed by a failed re-read still names the job', () => {
      const role = { companyName: 'Acme', positionTitle: 'Staff Designer', location: null, workMode: null, salary: null, technologies: [], description: '', benefits: [], companyClaims: [], postedBy: [] };
      const a = f.svc.create(['https://a.com/j/21'], false).created[0].id;
      seedRun(f, { jobId: a, kind: 'read', state: 'done', output: role });
      seedRun(f, { jobId: a, kind: 'read', state: 'failed' });
      expect(f.svc.createManual({ company: 'Acme', title: 'Staff Designer' })).toMatchObject({ duplicate: { id: a } });
    });
    it('a malformed read is skipped and the scan goes on', () => {
      const bad = f.svc.create(['https://a.com/j/9'], false).created[0].id;
      seedRun(f, { jobId: bad, kind: 'read', state: 'done', output: 'x' });
      f.handle.db.update(runs).set({ outputJson: '{"positionTitle": 5' }).where(eq(runs.jobId, bad)).run();
      const bad2 = f.svc.create(['https://a.com/j/8'], false).created[0].id;
      seedRun(f, { jobId: bad2, kind: 'read', state: 'done', output: { positionTitle: ['x'], companyName: {}, postedBy: 3 } });
      expect(f.svc.createManual(typedRole)).toMatchObject({ duplicate: { id: first } });
    });
  });

  it('same link names the job even with anyway (I4)', () => {
    const id = f.svc.create(['https://a.com/j/1'], false).created[0].id;
    const r = f.svc.createManual({ ...base, url: 'https://a.com/j/1?utm_source=x', anyway: true });
    expect(r).toMatchObject({ duplicate: { id }, sameLink: true });
    expect(f.handle.db.select().from(jobs).all()).toHaveLength(1);
  });
});

describe('run rules for a job with no link (I6, I8, I14)', () => {
  const hand = (title = 'Eng') => {
    const r = f.svc.createManual({ company: 'Linear', title, location: '', salary: '' });
    return 'created' in r ? r.created.id : expect.unreachable('no job was created');
  };
  const parse = { companyName: 'Acme', positionTitle: 'Eng', postedBy: [], employer: null };

  it('read refused with no link to read (I6)', async () => {
    const id = hand();
    expect(() => f.svc.run(id, 'read')).toThrow(new BadRequestException('This job has no link to read.'));
    expect(f.calls).toEqual([]);
    await f.svc.setSource(id, { text: 'Title: X' });
    f.calls.length = 0;
    expect(() => f.svc.run(id, 'read', true)).toThrow('This job has no link to read.');
    expect(status(id).sourceText).toBe('Title: X');
    expect(f.calls).toEqual([]);
    f.svc.run(id, 'read');
    expect(f.calls).toMatchObject([{ jobId: id, kind: 'read' }]);
  });

  it('a hand job with a link reads (I6)', () => {
    const id = hand();
    f.handle.db.update(jobs).set({ url: 'https://a.com/j/1' }).where(eq(jobs.id, id)).run();
    f.svc.run(id, 'read');
    expect(f.calls).toMatchObject([{ jobId: id, kind: 'read' }]);
  });

  describe('score asks for its chain (I14)', () => {
    const ask = (id: number) => {
      f.calls.length = 0;
      f.svc.run(id, 'score');
      return f.calls.map((c) => c.kind);
    };
    it('no research since the read -> screen', () => {
      const id = hand();
      expect(ask(id)).toEqual(['screen']);
    });
    it('a done research since the read -> score', () => {
      const id = hand();
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { client: null, facts: [] } });
      expect(ask(id)).toEqual(['score']);
    });
    it('a failed research since the read -> score', () => {
      const id = hand();
      seedRun(f, { jobId: id, kind: 'research', state: 'failed', errorKind: 'ai_timeout', error: 'slow' });
      expect(ask(id)).toEqual(['score']);
    });
    it('a stopped copy (flagged, not in the Inbox) -> score; a flagged job already in the Inbox takes the chain', () => {
      const a = hand();
      const b = hand('Other');
      f.handle.db.update(jobs).set({ duplicateOf: a, status: 'initialized' }).where(eq(jobs.id, b)).run();
      expect(ask(b)).toEqual(['score']);
      f.handle.db.update(jobs).set({ status: 'ingested' }).where(eq(jobs.id, b)).run();
      expect(ask(b)).toEqual(['screen']);
    });
    // A run that ends in a score is already coming: a second request (Score it, then Re-score) queues nothing.
    it.each([
      ['read', 'queued'], ['read', 'running'], ['screen', 'queued'], ['screen', 'running'],
      ['research', 'queued'], ['research', 'running'], ['score', 'queued'], ['score', 'running'],
    ] as const)('a live %s (%s) -> nothing', (kind, state) => {
      const id = hand();
      seedRun(f, { jobId: id, kind, state });
      expect(ask(id)).toEqual([]);
    });
    it.each(['done', 'failed', 'superseded'] as const)('a %s score, nothing live -> score', (state) => {
      const id = hand();
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { client: null, facts: [] } });
      seedRun(f, { jobId: id, kind: 'score', state, ...(state === 'done' && { output: scoreOut(5) }) });
      expect(ask(id)).toEqual(['score']);
    });
    // A score or screen (both snapshot the profile when claimed) running under an older profile works from stale inputs: a request
    // supersedes it, as before. A screen asks again for the chain from its screen.
    it.each([
      ['running', 'score', 'an older profile', -1, ['score']],
      ['running', 'score', 'the current profile', 0, []],
      // Back in the queue (a restart), it is claimed again under the profile then: nothing to replace.
      ['queued', 'score', 'an older profile', -1, []],
      ['running', 'screen', 'an older profile', -1, ['screen']],
      ['running', 'screen', 'the current profile', 0, []],
      ['queued', 'screen', 'an older profile', -1, []],
    ] as const)('a %s %s claimed under %s', (state, kind, _n, off, want) => {
      const id = hand();
      const v = f.handle.db.select().from(profile).get()!.version;
      if (kind === 'score') seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { client: null, facts: [] } });
      seedRun(f, { jobId: id, kind, state, profileVersion: v + off });
      expect(ask(id)).toEqual(want);
    });
    // Only a stale screen restarts the chain: a hand job with no research yet and only a stale score running gets a score.
    it('a hand job, no research since the read, a running score claimed under an older profile', () => {
      const id = hand();
      seedRun(f, { jobId: id, kind: 'score', state: 'running', profileVersion: f.handle.db.select().from(profile).get()!.version - 1 });
      expect(ask(id)).toEqual(['score']);
    });
    it('a live round does not count: it never ends in a score', () => {
      const id = hand();
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { client: null, facts: [] } });
      seedRun(f, { jobId: id, kind: 'round', state: 'running' });
      expect(ask(id)).toEqual(['score']);
    });
    it("another job's live score does not count", () => {
      const a = hand();
      const b = hand('Other');
      seedRun(f, { jobId: a, kind: 'score', state: 'running' });
      seedRun(f, { jobId: b, kind: 'research', state: 'done', output: { client: null, facts: [] } });
      expect(ask(b)).toEqual(['score']);
    });
    it('a research skip -> score', () => {
      const id = hand();
      seedRun(f, { jobId: id, kind: 'screen', state: 'done', output: { obviousMisfit: true, reason: 'no' } });
      expect(ask(id)).toEqual(['score']);
    });
    // the chain is the hand job's rule only; a linked job keeps the blocked score it had before item 1.
    it.each([
      ['Done, quick check cut', { status: 'done' }, 'superseded'],
      ['open, quick check failed', {}, 'failed'],
    ] as const)('a linked job with no research since its read (%s) -> score, never screen', (_, set, screen) => {
      const id = mk();
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: parse });
      seedRun(f, { jobId: id, kind: 'screen', state: screen });
      if (Object.keys(set).length) f.handle.db.update(jobs).set(set).where(eq(jobs.id, id)).run();
      expect(ask(id)).toEqual(['score']);
    });
    it('no read at all -> score (the blocked path is unchanged)', () => {
      const id = mk();
      expect(ask(id)).toEqual(['score']);
    });
  });

  it('detail of a hand job with old-shape research names the typed company (I8)', () => {
    const id = hand();
    seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { facts: [{ text: 'f', source: 's' }] } });
    expect(f.svc.detail(id).companyResearch?.research?.name).toBe('Linear');
  });
});

describe('your scores', () => {
  it('a score completing on a rated job reads its ratings once, for the rescore row and the dismissal both', () => {
    const id = mk('https://a.com/r/9');
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] } });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(6) });
    f.svc.setScores(id, { pay: 2 });
    f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 7 }).run();
    let reads = 0;
    const prep = f.handle.sqlite.prepare.bind(f.handle.sqlite);
    const spy = vi.spyOn(f.handle.sqlite, 'prepare').mockImplementation(((sql: string) => {
      if (/^select .* from "rating_events"/.test(sql)) reads++;
      return prep(sql);
    }) as typeof f.handle.sqlite.prepare);
    f.scoreDone(id, 5);
    spy.mockRestore();
    expect(status(id).status).toBe('done');
    expect(f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all().map((r) => r.kind)).toEqual(['score', 'rescore']);
    expect(reads).toBe(1);
  });

  it('list and the line sweep read rating_events once, whatever the job count, and each job gets its own ratings', () => {
    const read = { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] };
    const ids = [1, 2, 3, 4].map((i) => {
      const id = mk(`https://a.com/r/${i}`);
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: read });
      seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(4) });
      return id;
    });
    f.svc.setScores(ids[0], all(8));
    f.svc.setScores(ids[2], all(2));
    f.svc.setScores(ids[2], all(9));
    let reads = 0;
    const prep = f.handle.sqlite.prepare.bind(f.handle.sqlite);
    const spy = vi.spyOn(f.handle.sqlite, 'prepare').mockImplementation(((sql: string) => {
      if (/from "rating_events"/.test(sql) && !/"kind" = /.test(sql)) reads++;
      return prep(sql);
    }) as typeof f.handle.sqlite.prepare);
    const scores = new Map(f.svc.list().jobs.map((j) => [j.id, j.score]));
    expect(reads).toBe(1);
    expect(ids.map((id) => scores.get(id))).toEqual([8, 4, 9, 4]);
    f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    reads = 0;
    expect(f.svc.dismissBelowLine(5)).toEqual({ moved: 2 });
    expect(reads).toBe(1);
    spy.mockRestore();
    expect(ids.map((id) => status(id).status)).toEqual(['initialized', 'done', 'initialized', 'done']);
  });

  const read = { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] };
  const lastRunId = () => f.handle.db.select().from(runs).all().at(-1)!.id;
  const rows = (id: number) => f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).orderBy(ratingEvents.id).all();
  /** A job with a done read and a done score run; returns the ids of all three. */
  const rated = (url = 'https://a.com/j/1', ai = scoreOut(5, { skills: 7, level: 6, location: 10, pay: 3, culture: 6 })) => {
    const id = mk(url);
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: read });
    const readId = lastRunId();
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: ai });
    return { id, readId, scoreId: lastRunId() };
  };

  it('a criterion change moves the score in list, detail and the return (I1)', () => {
    const { id } = rated();
    expect(f.svc.setScores(id, { pay: 2, culture: 8 })).toEqual({ score: 6.6 });
    expect(f.svc.list().jobs[0]).toMatchObject({ score: 6.6, ratedByYou: 2, scoreYours: false });
    const d = f.svc.detail(id);
    expect(d.yourScores).toEqual({ pay: 2, culture: 8 });
    expect(d.score).toBe(6.6);
  });

  it('each change writes one score row with the AI snapshot and the runs in force (I4)', () => {
    const { id, readId, scoreId } = rated();
    f.svc.setScores(id, { pay: 2, culture: 8 });
    expect(rows(id)).toEqual([
      expect.objectContaining({ kind: 'score', by: 'user', criterion: 'pay', value: 2, aiValue: 3, aiScore: 5, score: 6.6, scoreRunId: scoreId, readRunId: readId, at: new Date(f.clock.t) }),
      expect.objectContaining({ kind: 'score', by: 'user', criterion: 'culture', value: 8, aiValue: 6, aiScore: 5, score: 6.6, scoreRunId: scoreId, readRunId: readId }),
    ]);
  });

  it('stores the source on every row it writes, and null without one', () => {
    const { id } = rated();
    f.svc.setScores(id, { pay: 2 });
    f.svc.setScores(id, { pay: null, culture: 8 }, 'back');
    expect(rows(id).map((r) => r.source)).toEqual([null, 'back', 'back']);
  });

  it('a key equal to its current value writes nothing; null clears with one row (I4)', () => {
    const { id } = rated();
    f.svc.setScores(id, { pay: 2 });
    f.svc.setScores(id, { pay: 2, skills: null });
    expect(rows(id)).toHaveLength(1);
    expect(f.svc.setScores(id, { pay: null })).toEqual({ score: 6.4 });
    expect(rows(id)).toHaveLength(2);
    expect(rows(id)[1]).toMatchObject({ criterion: 'pay', value: null, aiValue: 3, score: 6.4 });
    expect(f.svc.detail(id).yourScores).toEqual({});
  });

  it('a key given as undefined changes nothing', () => {
    const { id } = rated();
    f.svc.setScores(id, { pay: 2 });
    f.svc.setScores(id, { pay: undefined, culture: 8 });
    expect(f.svc.detail(id).yourScores).toEqual({ pay: 2, culture: 8 });
  });

  it('an unrated job keeps its AI score', () => {
    // No breakdown: an unrated job keeps the AI's own score (the fallback arm).
    rated('https://a.com/j/1', scoreOut(5));
    expect(f.svc.list().jobs[0]).toMatchObject({ score: 5, ratedByYou: 0, scoreYours: false });
    expect(f.svc.detail(f.svc.list().jobs[0].id).yourScores).toEqual({});
  });

  it('a job with no score run scores the mean of your criteria, with no runs in force', () => {
    const id = mk();
    expect(f.svc.setScores(id, { skills: 7, level: 6, pay: 5 })).toEqual({ score: 6 });
    expect(rows(id).map((r) => [r.aiValue, r.aiScore, r.scoreRunId, r.readRunId, r.score])).toEqual(Array(3).fill([null, null, null, null, 6]));
  });

  it('an output-less newer score run is not the one in force', () => {
    const { id, scoreId } = rated();
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: null });
    f.svc.setScores(id, { pay: 2 });
    expect(rows(id)[0]).toMatchObject({ scoreRunId: scoreId, aiScore: 5, aiValue: 3 });
  });

  it('dismissBelowLine judges the effective score (I1)', () => {
    line(true, 5);
    const a = rated('https://a.com/j/1', scoreOut(4, all(4))).id;
    const b = rated('https://b.com/j/1', scoreOut(6, all(6))).id;
    f.svc.setScores(a, { location: 10, level: 10 }); // not skills: your own Skills takes its share
    f.svc.setScores(b, { pay: 0, culture: 0 });
    expect([f.svc.detail(a).score, f.svc.detail(b).score]).toEqual([6, 4]);
    expect(f.svc.dismissBelowLine(5)).toEqual({ moved: 1 });
    expect([status(a).status, status(b).status]).toEqual(['initialized', 'done']);
    expect(f.svc.detail(b).timeline.at(-1)?.note).toBe(autoDismissNote(4, 5));
  });

  it('a new score run and a re-read keep your ratings; the score follows the new AI (I2)', () => {
    const { id } = rated();
    f.svc.setScores(id, { pay: 2, culture: 8 });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(7, all(7)) });
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: read });
    const d = f.svc.detail(id);
    expect(d.yourScores).toEqual({ pay: 2, culture: 8 });
    expect(d.score).toBe(6.3);
  });

  // Through the real write paths: the test above seeds the runs, so a re-read that wiped ratings would pass it.
  it('a re-read, research and a pasted source keep your ratings (I2)', async () => {
    const { id } = rated();
    f.svc.setScores(id, { pay: 2, culture: 6 });
    f.svc.run(id, 'read');
    f.svc.run(id, 'research');
    await f.svc.setSource(id, { text: 'Senior engineer at Acme. Remote. Pay 100k.' });
    expect(f.svc.detail(id).yourScores).toEqual({ pay: 2, culture: 6 });
  });

  it('the fold reads only score rows; a rescore row never changes a rating (I10)', () => {
    const { id } = rated();
    f.svc.setScores(id, { pay: 2 });
    f.handle.db.insert(ratingEvents).values({ jobId: id, kind: 'rescore', by: 'system', criterion: 'pay', value: 9, at: new Date(f.clock.t) }).run();
    expect(f.svc.detail(id).yourScores).toEqual({ pay: 2 });
  });

  it('a rating never moves a job (I8)', () => {
    line(true, 5);
    const inbox = rated('https://a.com/j/1').id;
    f.svc.markIngested(inbox);
    const done = rated('https://b.com/j/1').id;
    f.svc.setStatus(done, 'done', 'user', { outcome: 'Rejected' });
    f.svc.setScores(inbox, all(0));
    f.svc.setScores(done, all(10));
    expect([status(inbox).status, status(done).status]).toEqual(['ingested', 'done']);
  });

  it('an unknown job is 404 and writes nothing', () => {
    expect(() => f.svc.setScores(999, { pay: 2 })).toThrow(NotFoundException);
    expect(f.handle.db.select().from(ratingEvents).all()).toEqual([]);
  });

  describe('auto-dismiss judges the score your ratings make (I3)', () => {
    it('AI 3 but rated up stays', () => {
      line(true, 5);
      const { id } = rated('https://a.com/j/1', scoreOut(3, all(3)));
      f.svc.setScores(id, all(10));
      f.scoreDone(id, 3);
      expect(f.svc.detail(id).score).toBe(10);
      expect(status(id).status).toBe('ingested');
    });

    it('your six ratings above the line stay, with the AI below', () => {
      line(true, 5);
      const { id } = rated('https://a.com/j/1', scoreOut(3, all(3)));
      f.svc.setScores(id, all(8));
      f.scoreDone(id, 3);
      expect(status(id).status).toBe('ingested');
    });

    it('AI 7 but rated down goes, the note carrying your score', () => {
      line(true, 5);
      const { id } = rated();
      f.svc.setScores(id, all(2));
      f.scoreDone(id, 7);
      expect(status(id).status).toBe('done');
      expect(f.svc.detail(id).timeline.at(-1)?.note).toBe(autoDismissNote(2, 5));
    });

    it('after a refresh: the refresh note and the listed score are your score', () => {
      line(true, 5);
      const { id } = rated();
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { facts: [] }, intent: 'refresh' });
      f.svc.setScores(id, all(2));
      f.scoreDone(id, 7);
      expect(f.svc.detail(id).timeline.at(-1)?.note).toBe(autoDismissAfterRefreshNote(2, 5));
      expect(f.svc.list().rejected[0]).toMatchObject({ score: 2, refresh: true });
    });

    it('an output-less run never acts, even on a score your ratings make', () => {
      line(true, 5);
      const id = mk();
      f.svc.setScores(id, all(2));
      f.scoreDone(id, null);
      expect(status(id).status).toBe('ingested');
    });

    it('a queued run does not block', () => {
      line(true, 5);
      const { id } = rated();
      seedRun(f, { jobId: id, kind: 'screen', state: 'queued' });
      f.svc.setScores(id, all(2));
      f.scoreDone(id, 7);
      expect(status(id).status).toBe('done');
    });
  });

  describe('a new AI score on a rated job is recorded as one rescore row (I4)', () => {
    it('with the new run, its score and the score it makes', () => {
      const { id, readId } = rated();
      f.svc.setScores(id, { pay: 2 });
      f.scoreDone(id, 7);
      const scoreRunId = lastRunId();
      expect(rows(id).filter((r) => r.kind === 'rescore')).toEqual([
        expect.objectContaining({ by: 'system', criterion: null, value: null, aiValue: null, aiScore: 7, score: f.svc.detail(id).score, scoreRunId, readRunId: readId, at: new Date(f.clock.t) }),
      ]);
      expect(f.svc.detail(id).score).toBe(2); // the new run has no breakdown: only pay 2 has a value
    });

    it('none on an unrated job, none for an output-less run', () => {
      const a = rated('https://a.com/j/1').id;
      f.scoreDone(a, 7);
      const b = rated('https://b.com/j/1').id;
      f.svc.setScores(b, { pay: 2 });
      f.scoreDone(b, null);
      expect(f.handle.db.select().from(ratingEvents).all().filter((r) => r.kind === 'rescore')).toEqual([]);
    });

    it('leaves your ratings as they were (I10)', () => {
      const { id } = rated();
      f.svc.setScores(id, { pay: 2, culture: 4 });
      f.scoreDone(id, 7);
      expect(rows(id).filter((r) => r.kind === 'rescore')).toHaveLength(1);
      expect(f.svc.detail(id).yourScores).toEqual({ pay: 2, culture: 4 });
    });
  });

  it('a rated hand job scores the mean of your ratings, then the AI-relative rule once the AI scores it (I13)', () => {
    const r = f.svc.createManual({ company: 'Linear', title: 'Eng' });
    const id = 'created' in r ? r.created.id : expect.unreachable('no job was created');
    f.svc.setScores(id, { pay: 0, culture: 1 });
    expect(f.svc.detail(id).score).toBe(0.5);
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(7, all(7)) });
    f.scoreDone(id, 7);
    expect(f.svc.detail(id).score).toBe(4.8);
  });

  describe('a note rides with a rating', () => {
    /** What the readers compute over a job's rows: the fold, the pairs the lessons and the agreement read, and the feed's line count. */
    const reading = (id: number) => ({
      fold: foldRatings(ratingRows(f.handle, id)),
      pairs: storedPairs(f.handle, ratingRows(f.handle)),
      feed: new ActivityService(f.handle, () => f.clock.t).list().events.filter((e) => e.jobId === id).length,
    });

    it('a note with no value change writes one note row and no score row (I4, I4c)', () => {
      const { id } = rated();
      f.svc.setScores(id, { pay: 2 });
      const before = rows(id).length;
      expect(f.svc.setScores(id, { note: { pay: 'paid well, but the commute' } })).toEqual({ score: 6.2 });
      expect(rows(id)).toHaveLength(before + 1); // no other row appeared
      expect(rows(id).at(-1)).toMatchObject({
        kind: 'note', by: 'user', criterion: 'pay', value: null, note: 'paid well, but the commute',
        aiValue: null, aiScore: null, scoreRunId: null, source: null, score: 6.2, at: new Date(f.clock.t),
      });
      expect(f.svc.detail(id).yourScores).toEqual({ pay: 2 });
      expect(f.svc.detail(id).score).toBe(6.2);
    });

    it('a cleared note stores NULL, and so does an empty or whitespace-only one', () => {
      const { id } = rated();
      f.svc.setScores(id, { note: { pay: null } });
      expect(rows(id).map((r) => [r.kind, r.criterion, r.note, r.value])).toEqual([['note', 'pay', null, null]]);
      f.svc.setScores(id, { note: { culture: '', skills: '   ' } });
      expect(rows(id).map((r) => [r.kind, r.criterion, r.note])).toEqual([
        ['note', 'pay', null], ['note', 'culture', null], ['note', 'skills', null],
      ]);
      expect(f.svc.detail(id).yourScores).toEqual({});
    });

    it('a note on a criterion nobody rated writes its row and leaves the fold and the score alone', () => {
      const { id } = rated();
      f.svc.setScores(id, { note: { culture: 'the team looks fine' } });
      expect(rows(id)).toHaveLength(1);
      expect(rows(id)[0]).toMatchObject({ kind: 'note', criterion: 'culture', value: null, note: 'the team looks fine' });
      expect(f.svc.detail(id).yourScores).toEqual({});
      expect(f.svc.detail(id).score).toBe(6.4); // the AI's own, unchanged
    });

    it('two criteria noted in one body write two rows, in the order given: the arm a scalar note cannot pass', () => {
      const { id } = rated();
      const hostile = 'a $b | c [d] * e -f\nsecond line';
      f.svc.setScores(id, { note: { pay: hostile, culture: 'fine' } });
      expect(rows(id).map((r) => [r.kind, r.criterion, r.note])).toEqual([['note', 'pay', hostile], ['note', 'culture', 'fine']]);
    });

    it('the patch takes a note-only body and refuses one with neither a score key nor a note entry', () => {
      expect(YourScoresPatch.safeParse({ note: { pay: 'x' } }).success).toBe(true);
      expect(YourScoresPatch.safeParse({ note: { pay: null } }).success).toBe(true);
      for (const bad of [{}, { note: {} }, { note: { growth: 'x' } }, { note: 'x' }, { note: { pay: 5 } }, { note: { pay: null }, bogus: 1 }])
        expect(YourScoresPatch.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    });

    it('a body with no note key writes only score rows: one rating, and Back with all seven nulls', () => {
      const { id } = rated();
      expect(YourScoresPatch.safeParse({ pay: 7 }).success).toBe(true); // the note record is optional, so a rating-only body parses
      f.svc.setScores(id, { pay: 7 });
      expect(rows(id).map((r) => [r.kind, r.criterion, r.value, r.note])).toEqual([['score', 'pay', 7, null]]);
      // A Back row sent all six keys null; a key already null changes nothing, so rate all six first.
      const back = rated('https://b.com/j/1').id;
      const cleared: YourScoresPatch = { skills: null, level: null, location: null, pay: null, bonus_equity: null, culture: null };
      expect(BREAKDOWN_KEYS).toHaveLength(6);
      expect(YourScoresPatch.safeParse(cleared).success).toBe(true);
      f.svc.setScores(back, { skills: 1, level: 2, location: 3, pay: 4, bonus_equity: 5, culture: 6 });
      expect(rows(back)).toHaveLength(6);
      f.svc.setScores(back, cleared, 'back');
      expect(rows(back)).toHaveLength(12);
      expect(rows(back).every((r) => r.note === null)).toBe(true);
      expect(rows(back).slice(6).map((r) => `${r.kind}:${r.criterion}:${r.value}:${r.source}`)).toEqual(BREAKDOWN_KEYS.map((k) => `score:${k}:null:back`));
    });

    it('a note beside a value change writes the score rows first and the note rows after', () => {
      const { id } = rated();
      expect(f.svc.setScores(id, { pay: 2, culture: 8, note: { pay: 'x', culture: 'y' } })).toEqual({ score: 6.6 });
      expect(rows(id).map((r) => [r.kind, r.criterion, r.value, r.note])).toEqual([
        ['score', 'pay', 2, null], ['score', 'culture', 8, null], ['note', 'pay', null, 'x'], ['note', 'culture', null, 'y'],
      ]);
    });

    it('a note-only save changes nothing the readers compute: fold, pairs, differ, agreement and the feed (I4b)', () => {
      const { id } = rated();
      f.svc.setScores(id, { pay: 2 }); // a rated criterion, against the AI's 3
      const before = reading(id);
      expect(before.pairs).toHaveLength(1); // the arm only means something with a pair that could move
      expect(before.feed).toBeGreaterThan(0);
      expect(differ(before.pairs)[3]).toEqual({ criterion: 'pay', delta: -1 });
      f.svc.setScores(id, { note: { pay: 'still good', culture: 'never mind' } }); // a rated and an unrated criterion
      const after = reading(id);
      expect(after.fold).toEqual(before.fold);
      expect(after.pairs).toEqual(before.pairs);
      expect(differ(after.pairs)).toEqual(differ(before.pairs));
      expect(agreement(after.pairs, f.clock.t).counted).toBe(agreement(before.pairs, f.clock.t).counted);
      expect(after.feed).toBe(before.feed);
    });

    it('the same holds once a rescore has landed: pairs still reads the newest no-source score row (I4b)', () => {
      const { id } = rated();
      f.svc.setScores(id, { pay: 2 });
      f.scoreDone(id, 7); // a rescore row lands under the rating
      const before = reading(id);
      expect(before.pairs).toHaveLength(1);
      expect(before.pairs[0]).toMatchObject({ key: 'pay', value: 2, ai: 3 });
      f.svc.setScores(id, { note: { pay: 'still good' } });
      const after = reading(id);
      expect(after.fold).toEqual(before.fold);
      expect(after.pairs).toEqual(before.pairs);
      expect(differ(after.pairs)).toEqual(differ(before.pairs));
      expect(agreement(after.pairs, f.clock.t).counted).toBe(agreement(before.pairs, f.clock.t).counted);
      expect(after.feed).toBe(before.feed);
    });

    it('a note-only save leaves the fold and newLessons alone but still fires the lessons hook (I8)', async () => {
      const { id } = rated();
      const cursor = rows(id).at(-1)?.id ?? 0; // no rating row yet
      f.svc.setScores(id, { pay: 2 });
      expect(newLessons(ratingRows(f.handle), cursor)).toBe(1); // the rating is one new lesson
      await new Promise(setImmediate); // the rating's own hook call, before the counting starts
      let fired = 0;
      f.svc.onLessons(() => fired++);
      f.svc.setScores(id, { note: { pay: 'still good' } });
      expect(fired).toBe(0); // never inside the write
      await new Promise(setImmediate);
      expect(fired).toBe(1); // setScores fires the hook on every write, a note-only one included
      expect(newLessons(ratingRows(f.handle), cursor)).toBe(1); // the note row is not a lesson
      expect(foldRatings(ratingRows(f.handle, id))).toEqual({ pay: 2 });
    });

    it('a 501-code-point note whose 500th code unit is a high surrogate is clipped by code point, not code unit (Review Focus 1)', () => {
      const { id } = rated();
      const note = 'a'.repeat(499) + '\u{1F600}' + 'a'; // 501 code points, 502 code units: the pair straddles index 499
      expect(Array.from(note)).toHaveLength(501);
      expect(YourScoresPatch.safeParse({ note: { pay: note } }).success).toBe(true); // the schema caps nothing
      f.svc.setScores(id, { note: { pay: note } });
      const stored = rows(id)[0].note ?? expect.unreachable('no note was stored');
      expect(stored).toHaveLength(501); // code units kept, so the pair is whole
      expect(stored.endsWith('\u{1F600}')).toBe(true);
      expect(stored).not.toContain('\u{FFFD}'); // slice(0, 500) would store one
    });

    it('a note is stored trimmed, so stray whitespace never reaches the column', () => {
      const { id } = rated();
      f.svc.setScores(id, { note: { pay: '  paid well  ' } });
      const stored = rows(id)[0].note ?? expect.unreachable('no note was stored');
      expect(stored).toBe('paid well');
    });

    it('a move back whose scores and note the line refuses stores nothing: one transaction, both discarded (Review Focus 2)', () => {
      line(true, 5);
      const id = mk('https://a.com/j/1');
      f.scoreDone(id, 3);
      expect(status(id).status).toBe('done');
      const before = allEvents(id).length;
      expect(() => f.svc.moveBack(id, allEvents(id).at(-1)!.id, { pay: 1, note: { pay: 'worth it anyway' } }))
        .toThrow(new ConflictException('Your scores keep it below your line of 5.'));
      expect(rows(id)).toHaveLength(0); // the score row and the note row both rolled back
      expect(allEvents(id)).toHaveLength(before); // no done -> ingested event
      expect(status(id).status).toBe('done');
    });

    it('a note insert that fails rolls the whole save back: the score rows and the first note row with it (multi-unit fixture, I8)', () => {
      const { id } = rated();
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      // Three inserts in one transaction: the score rows, then one note row per criterion. The trigger fails the second note.
      f.handle.sqlite.exec("create trigger note_fail before insert on rating_events when new.kind = 'note' and new.criterion = 'culture' begin select raise(abort, 'note trigger'); end");
      expect(() => f.svc.setScores(id, { pay: 7, culture: 8, note: { pay: 'x', culture: 'y' } })).toThrow(/note trigger/);
      expect(rows(id)).toHaveLength(0);
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'note-save', jobId: id, criterion: 'culture', error: expect.stringContaining('note trigger') }));
      // Exactly one: the fixture writes two notes and only the culture one fails, so a warn moved out of the catch
      // would fire for the pay note as well and read 2 here.
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });

    it('a note save that succeeds logs no note-save warning', () => {
      const { id } = rated();
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      f.svc.setScores(id, { pay: 7, note: { pay: 'worth it anyway' } });
      // The save landed - a score row and the note row - so this arm cannot pass by writing nothing.
      expect(rows(id).map((x) => x.kind)).toEqual(['score', 'note']);
      expect(rows(id)[1].note).toBe('worth it anyway');
      expect(warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'note-save' }));
      expect(warn).not.toHaveBeenCalled(); // and nothing else either: a clean save is silent
      warn.mockRestore();
    });

    it('atomicity is per setScores call, not per batch: the first job lands, the second rolls back to 0 (I8)', () => {
      const a = rated('https://a.com/j/1').id;
      const b = rated('https://b.com/j/1').id;
      // The trigger fires only on the second job's second note, so job A commits and job B does not.
      f.handle.sqlite.exec("create trigger note_fail_b before insert on rating_events when new.kind = 'note' and new.note = 'b2' begin select raise(abort, 'note trigger'); end");
      f.svc.setScores(a, { pay: 7, culture: 8, note: { pay: 'a1', culture: 'a2' } });
      expect(() => f.svc.setScores(b, { pay: 7, culture: 8, note: { pay: 'b1', culture: 'b2' } })).toThrow(/note trigger/);
      expect(rows(a)).toHaveLength(4); // two score rows and two note rows, committed
      expect(rows(b)).toHaveLength(0);
    });
  });

  describe('the notes come back on the job detail', () => {
    /** Hostile note text: a space, a newline, `$`, `|`, `[`, `*` and a leading `-`. */
    const HOSTILE = 'a $b | c [d] * e -f\nsecond line';
    /** The read the web must spell: `yourNotes` is optional, so an absent field reads as none rather than throwing. */
    const notes = (id: number) => f.svc.detail(id).yourNotes ?? {};
    const rawRow = (id: number, v: { kind: string; criterion?: string | null; value?: number | null; note?: string | null }) =>
      f.handle.db
        .insert(ratingEvents)
        .values({ jobId: id, by: 'user', kind: v.kind, criterion: v.criterion ?? null, value: v.value ?? null, note: v.note ?? null, at: new Date(f.clock.t) })
        .run();

    it('each criterion carries its newest note', () => {
      const { id } = rated();
      f.svc.setScores(id, { note: { pay: 'paid well', culture: 'the team' } });
      expect(notes(id)).toStrictEqual({ pay: 'paid well', culture: 'the team' });
      f.svc.setScores(id, { note: { pay: 'paid better' } });
      expect(notes(id)).toStrictEqual({ pay: 'paid better', culture: 'the team' });
    });

    it('a cleared note is absent, and so is an empty or whitespace-only one', () => {
      const { id } = rated();
      f.svc.setScores(id, { note: { pay: 'paid well', culture: 'the team' } });
      expect(notes(id)).toStrictEqual({ pay: 'paid well', culture: 'the team' }); // nothing to clear before this line
      f.svc.setScores(id, { note: { pay: null } }); // an explicit clear stores NULL
      expect(Object.keys(notes(id))).toStrictEqual(['culture']); // the key is gone, not undefined
      f.svc.setScores(id, { note: { culture: '' } }); // empty stores NULL too
      expect(Object.keys(notes(id))).toStrictEqual([]);
      f.svc.setScores(id, { note: { pay: 'again', culture: '   ' } }); // whitespace stores NULL, a real one beside it does not
      expect(notes(id)).toStrictEqual({ pay: 'again' });
    });

    it('a note on a criterion nobody rated is carried, and the fold and the score stay untouched', () => {
      const { id } = rated();
      f.svc.setScores(id, { note: { culture: 'the team looks fine' } });
      expect(notes(id)).toStrictEqual({ culture: 'the team looks fine' });
      expect(f.svc.detail(id).yourScores).toStrictEqual({});
      expect(f.svc.detail(id).score).toBe(6.4); // the AI's own, unchanged
    });

    it('hostile note text comes back as stored', () => {
      const { id } = rated();
      f.svc.setScores(id, { note: { pay: HOSTILE } });
      expect(notes(id)).toStrictEqual({ pay: HOSTILE });
    });

    it('the read is job-scoped: each job carries only its own notes, and a job with none carries none (multi-unit)', () => {
      const a = rated('https://a.com/j/1').id;
      const b = rated('https://b.com/j/1').id;
      const c = rated('https://c.com/j/1').id;
      f.svc.setScores(a, { note: { pay: 'a note', culture: 'a culture' } });
      f.svc.setScores(b, { note: { pay: 'b note' } });
      expect(notes(a)).toStrictEqual({ pay: 'a note', culture: 'a culture' });
      expect(notes(b)).toStrictEqual({ pay: 'b note' });
      expect(notes(c)).toStrictEqual({}); // no rows of its own, and none of the other two's
    });

    it('the notes read is a job-scoped select, not the all-jobs read', () => {
      // No runs, so the learned line reads nothing: every rating_events select here must be this job's own.
      const id = mk('https://a.com/j/1');
      f.svc.setScores(id, { note: { pay: 'x' } });
      const sql: string[] = [];
      const prep = f.handle.sqlite.prepare.bind(f.handle.sqlite);
      const spy = vi.spyOn(f.handle.sqlite, 'prepare').mockImplementation(((s: string) => {
        sql.push(s);
        return prep(s);
      }) as typeof f.handle.sqlite.prepare);
      expect(notes(id)).toStrictEqual({ pay: 'x' });
      spy.mockRestore();
      const reads = sql.filter((s) => /from "rating_events"/.test(s));
      expect(reads.length).toBeGreaterThan(0); // the arm means nothing with no read to look at
      expect(reads.filter((s) => !/"job_id" = \?/.test(s))).toStrictEqual([]); // no unscoped all-jobs read
    });

    it('only note rows on a criterion are folded: a score row carrying a note, an unknown key, a null key and another kind are skipped', () => {
      const { id } = rated();
      f.svc.setScores(id, { pay: 2 });
      expect(notes(id)).toStrictEqual({}); // the rating writes a score row with no note
      f.svc.setScores(id, { note: { skills: 'the stack' } });
      expect(notes(id)).toStrictEqual({ skills: 'the stack' }); // a note the fold does carry, so every skip below is real
      rawRow(id, { kind: 'score', criterion: 'pay', value: 3, note: 'not a note' });
      expect(notes(id)).toStrictEqual({ skills: 'the stack' });
      expect(f.svc.detail(id).yourScores).toStrictEqual({ pay: 3 }); // the same row still folds as a rating
      rawRow(id, { kind: 'note', criterion: 'vibes', note: 'unknown key' });
      rawRow(id, { kind: 'note', note: 'no key' });
      rawRow(id, { kind: 'rescore', criterion: 'pay', note: 'another kind' });
      expect(notes(id)).toStrictEqual({ skills: 'the stack' }); // none of the three landed
    });
  });
});

describe('rejected automatically', () => {
  const scored = (url: string, score: number) => {
    const id = mk(url);
    f.svc.markIngested(id);
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(score) });
    return id;
  };
  const newest = (id: number) => allEvents(id).at(-1) ?? expect.unreachable('the job has no status event');
  const rejected = () => f.svc.list().rejected;
  const signals = (id: number) => f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all();
  /** A move back's state, Done -> Inbox with its event, without moveBack's listed check (so an OK'd job can be moved too). */
  const moveBack = (id: number) => {
    f.handle.db.update(jobs).set({ status: 'ingested', outcome: null }).where(eq(jobs.id, id)).run();
    f.handle.db.insert(statusEvents).values({ jobId: id, fromStatus: 'done', toStatus: 'ingested', at: new Date(f.clock.t) }).run();
  };

  describe('I1: which jobs are listed', () => {
    it('a plain auto-dismissal is listed with its score, line and event, and the event stores them', () => {
      line(true, 5);
      const id = mk();
      f.scoreDone(id, 3);
      const e = newest(id);
      expect(e).toMatchObject({ dismissScore: 3, dismissBelow: 5, refreshScore: null });
      expect(rejected()).toEqual([{ jobId: id, eventId: e.id, score: 3, below: 5, refresh: false, at: new Date(f.clock.t).toISOString() }]);
    });

    it('a dismissal after a research refresh is listed with refresh true', () => {
      line(true, 5);
      const id = scored('https://a.com/j/1', 8);
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'A', positionTitle: 'E', technologies: [] } });
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { facts: [] }, intent: 'refresh' });
      f.scoreDone(id, 3);
      expect(newest(id)).toMatchObject({ dismissScore: 3, dismissBelow: 5, refreshScore: 3, refreshBelow: 5 });
      expect(rejected()).toMatchObject([{ jobId: id, score: 3, below: 5, refresh: true }]);
    });

    it("Profile's sweep (dismissBelowLine) is listed", () => {
      line(true, 5);
      const id = scored('https://a.com/j/1', 2);
      expect(f.svc.dismissBelowLine(5)).toEqual({ moved: 1 });
      expect(rejected()).toEqual([expect.objectContaining({ jobId: id, eventId: newest(id).id, score: 2, below: 5, refresh: false })]);
    });

    it('a user Pass, even with a note typed as a dismissal note, is not listed; a dismissed neighbour is (2-job fixture)', () => {
      line(true, 5);
      const a = scored('https://a.com/j/1', 3);
      const b = mk('https://b.com/j/1');
      f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned', note: autoDismissNote(3, 5) });
      f.scoreDone(b, 3);
      expect(rejected().map((r) => r.jobId)).toEqual([b]);
    });

    it('an archived dismissal is not listed', () => {
      line(true, 5);
      const [a, b] = [mk('https://a.com/j/1'), mk('https://b.com/j/1')];
      f.scoreDone(a, 3);
      f.scoreDone(b, 3);
      f.svc.patch(a, { archived: true });
      expect(rejected().map((r) => r.jobId)).toEqual([b]);
    });

    it("a job whose own status is not Done is not listed, even when its newest event is the dismissal's", () => {
      line(true, 5);
      const [a, b] = [mk('https://a.com/j/1'), mk('https://b.com/j/1')];
      f.scoreDone(a, 3);
      f.scoreDone(b, 3);
      f.handle.db.update(jobs).set({ status: 'applied' }).where(eq(jobs.id, a)).run(); // status and newest event out of step
      expect(rejected().map((r) => r.jobId)).toEqual([b]);
    });

    it('a job moved to Applied after its dismissal is not listed', () => {
      line(true, 5);
      const [a, b] = [mk('https://a.com/j/1'), mk('https://b.com/j/1')];
      f.scoreDone(a, 3);
      f.scoreDone(b, 3);
      f.svc.setStatus(a, 'applied', 'user');
      expect(rejected().map((r) => r.jobId)).toEqual([b]);
    });

    it('a job confirmed with OK (an ok signal on its event) is not listed; an ok on an older dismissal does not hide a new one', () => {
      line(true, 5);
      const [a, b] = [mk('https://a.com/j/1'), mk('https://b.com/j/1')];
      f.scoreDone(a, 3);
      f.scoreDone(b, 3);
      const ok = (id: number) => f.handle.db.insert(ratingEvents).values({ jobId: id, kind: 'ok', by: 'user', statusEventId: newest(id).id, at: new Date(f.clock.t) }).run();
      ok(a);
      expect(rejected().map((r) => r.jobId)).toEqual([b]);
      moveBack(a);
      f.scoreDone(a, 2.5); // still moved back: kept
      expect(status(a).status).toBe('ingested');
      f.svc.setStatus(a, 'applied', 'user');
      f.handle.db.update(jobs).set({ status: 'ingested' }).where(eq(jobs.id, a)).run();
      f.handle.db.insert(statusEvents).values({ jobId: a, fromStatus: 'applied', toStatus: 'ingested', at: new Date(f.clock.t) }).run();
      f.scoreDone(a, 2); // no longer moved back: dismissed again, a new event
      expect(rejected().map((r) => [r.jobId, r.eventId, r.score])).toEqual([[b, newest(b).id, 3], [a, newest(a).id, 2]]);
    });

    it.each(['dismiss_score', 'dismiss_below'])('an event with %s null is not listed, its neighbour is (2-job fixture)', (col) => {
      line(true, 5);
      const [a, b] = [mk('https://a.com/j/1'), mk('https://b.com/j/1')];
      f.scoreDone(a, 3);
      f.scoreDone(b, 3);
      f.handle.sqlite.prepare(`UPDATE status_events SET ${col} = NULL WHERE job_id = ?`).run(a);
      expect(rejected().map((r) => r.jobId)).toEqual([b]);
    });

    it('a dismissal event that is not the newest is not listed (a later done -> done event, written by hand: an outcome edit writes none)', () => {
      line(true, 5);
      const id = mk();
      f.scoreDone(id, 3);
      f.handle.db.insert(statusEvents).values({ jobId: id, fromStatus: 'done', toStatus: 'done', outcome: 'Abandoned', at: new Date(f.clock.t) }).run();
      expect(rejected()).toEqual([]);
    });

    it('a newest event that carries a dismissal score but does not move to Done is not listed', () => {
      line(true, 5);
      const id = mk();
      f.scoreDone(id, 3);
      f.handle.db.insert(statusEvents).values({ jobId: id, fromStatus: 'done', toStatus: 'ingested', dismissScore: 3, dismissBelow: 5, at: new Date(f.clock.t) }).run();
      expect(status(id).status).toBe('done');
      expect(rejected()).toEqual([]);
    });

    it('a dismissal event on a job no longer Done is not listed', () => {
      line(true, 5);
      const id = mk();
      f.scoreDone(id, 3);
      f.handle.db.update(jobs).set({ status: 'applied', outcome: null }).where(eq(jobs.id, id)).run();
      expect(rejected()).toEqual([]);
    });

    it('sorts by score, highest first, ties newest dismissal first (R3)', () => {
      line(true, 5);
      const [a, b, c] = [mk('https://a.com/j/1'), mk('https://b.com/j/1'), mk('https://c.com/j/1')];
      f.scoreDone(c, 4);
      f.scoreDone(b, 2);
      f.scoreDone(a, 4); // the older job's dismissal is the newer one
      expect(rejected().map((r) => r.jobId)).toEqual([a, c, b]);
    });

    it('list returns the line and no refreshDismissed', () => {
      line(true, 6);
      const d = f.svc.list();
      expect(d.line).toBe(6);
      expect(d).not.toHaveProperty('refreshDismissed');
    });
  });

  describe('I5: Pass and I applied write signals', () => {
    const kinds = (id: number) => signals(id).filter((s) => s.kind !== 'score').map((s) => s.kind);

    it('I applied from the Inbox writes one applied row with the effective and AI scores, the runs and its event', () => {
      const id = scored('https://a.com/j/1', 6);
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'A', positionTitle: 'E', technologies: [] } });
      f.svc.setScores(id, all(8));
      f.clock.t += 1000;
      f.svc.setStatus(id, 'applied', 'user');
      const runsOf = f.handle.db.select().from(runs).where(eq(runs.jobId, id)).all();
      const rows = signals(id).filter((s) => s.kind === 'applied');
      expect(rows).toEqual([expect.objectContaining({
        jobId: id, kind: 'applied', by: 'user', criterion: null, value: null, aiScore: 6, score: 8,
        // signal() (jobs.service.ts:594) writes neither: a signal has no criterion to snapshot an AI value
        // against, and `source` is the score row's back/undo marker. Both stay null on this path.
        aiValue: null, source: null,
        scoreRunId: runsOf.find((r) => r.kind === 'score')?.id, readRunId: runsOf.find((r) => r.kind === 'read')?.id,
        statusEventId: newest(id).id, at: new Date(f.clock.t),
      })]);
    });

    it('its Undo deletes the applied row with the event, with no foreign-key error', () => {
      const id = scored('https://a.com/j/1', 6);
      f.svc.setStatus(id, 'applied', 'user');
      expect(kinds(id)).toEqual(['applied']);
      f.svc.setStatus(id, 'ingested', 'user');
      expect(status(id).status).toBe('ingested');
      expect(kinds(id)).toEqual([]);
    });

    it('a Pass (Inbox to Done, Abandoned) writes one pass row on its event', () => {
      const id = scored('https://a.com/j/1', 6);
      f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', note: 'nah' });
      expect(signals(id)).toEqual([expect.objectContaining({ kind: 'pass', by: 'user', score: 6, aiScore: 6, statusEventId: newest(id).id })]);
    });

    it('Pass with outcome Rejected, Inbox to interviewing, applied to Done, initialized moves and the system dismissal write none (multi-job)', () => {
      line(true, 5);
      const rej = scored('https://a.com/j/1', 6);
      f.svc.setStatus(rej, 'done', 'user', { outcome: 'Rejected' });
      const iv = scored('https://b.com/j/1', 6);
      f.svc.setStatus(iv, 'interviewing', 'user');
      const ap = scored('https://c.com/j/1', 6);
      f.svc.setStatus(ap, 'applied', 'user');
      f.svc.setStatus(ap, 'done', 'user', { outcome: 'Abandoned' });
      const init = mk('https://d.com/j/1');
      f.svc.setStatus(init, 'applied', 'user');
      const initDone = mk('https://e.com/j/1');
      f.svc.setStatus(initDone, 'done', 'user', { outcome: 'Abandoned' });
      const sys = mk('https://f.com/j/1');
      f.scoreDone(sys, 3);
      expect(status(sys).status).toBe('done');
      const sysApplied = scored('https://g.com/j/1', 6);
      f.svc.setStatus(sysApplied, 'applied', 'system');
      expect([rej, iv, ap, init, initDone, sys, sysApplied].map(kinds)).toEqual([[], [], ['applied'], [], [], [], []]);
    });
  });

  describe('I12: a moved-back job is kept', () => {
    it('summary says movedBack; a score run and the sweep keep it, a job never moved back is dismissed (2-job fixture)', () => {
      line(true, 5);
      const [a, b] = [mk('https://a.com/j/1'), scored('https://b.com/j/1', 2)];
      f.scoreDone(a, 3);
      moveBack(a);
      const summary = (id: number) => f.svc.list().jobs.find((j) => j.id === id) ?? expect.unreachable('the job is not listed');
      expect(summary(a).movedBack).toBe(true);
      expect(f.svc.detail(a).movedBack).toBe(true);
      expect(summary(b).movedBack).toBe(false);
      f.scoreDone(a, 2);
      expect(status(a).status).toBe('ingested');
      expect(f.svc.dismissBelowLine(5)).toEqual({ moved: 1 });
      expect([status(a).status, status(b).status]).toEqual(['ingested', 'done']);
      const c = mk('https://c.com/j/1');
      f.scoreDone(c, 2);
      expect(status(c).status).toBe('done');
    });

    it('I applied then its Undo: not moved back while applied, moved back again after the Undo', () => {
      line(true, 5);
      const id = mk();
      f.scoreDone(id, 3);
      moveBack(id);
      f.svc.setStatus(id, 'applied', 'user');
      expect(f.svc.detail(id).movedBack).toBe(false);
      f.svc.setStatus(id, 'ingested', 'user');
      expect(f.svc.detail(id).movedBack).toBe(true);
      f.scoreDone(id, 2);
      expect(status(id).status).toBe('ingested');
    });

    it('a job not in the Inbox is not moved back, whatever its newest event says', () => {
      line(true, 5);
      const id = mk();
      f.scoreDone(id, 3);
      moveBack(id);
      f.handle.db.update(jobs).set({ status: 'applied' }).where(eq(jobs.id, id)).run();
      expect(f.svc.detail(id).movedBack).toBe(false);
    });

    it('an Inbox job whose newest event is not done -> ingested is not moved back', () => {
      line(true, 5);
      const id = mk();
      f.scoreDone(id, 3);
      f.handle.db.update(jobs).set({ status: 'ingested', outcome: null }).where(eq(jobs.id, id)).run();
      f.handle.db.insert(statusEvents).values({ jobId: id, fromStatus: 'applied', toStatus: 'ingested', at: new Date(f.clock.t) }).run();
      expect(f.svc.detail(id).movedBack).toBe(false);
      f.handle.db.insert(statusEvents).values({ jobId: id, fromStatus: 'done', toStatus: 'applied', at: new Date(f.clock.t) }).run();
      expect(f.svc.detail(id).movedBack).toBe(false);
    });
  });
});

describe('OK, move back and their Undos', () => {
  const GONE = 'That job is no longer in Filtered.';
  const newest = (id: number) => allEvents(id).at(-1) ?? expect.unreachable('the job has no status event');
  const rows = (id: number) => f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all();
  const kinds = (id: number) => rows(id).map((r) => r.kind);
  const listed = () => f.svc.list().rejected.map((r) => [r.jobId, r.eventId]);
  /** A job auto-dismissed at AI `score` (no breakdown) under the line `below`. */
  const dismissed = (url: string, score = 3, below = 5) => {
    line(true, below);
    const id = mk(url);
    f.scoreDone(id, score);
    expect(status(id).status).toBe('done');
    return id;
  };
  const conflict = (fn: () => unknown, message: string) => expect(fn).toThrow(new ConflictException(message));
  const bad = (fn: () => unknown, message: string) => expect(fn).toThrow(new BadRequestException(message));

  describe('OK (I3, I5, I8)', () => {
    it('writes one ok row per item on its dismissal event with the scores and runs; both leave the list', () => {
      const [a, b] = [dismissed('https://a.com/j/1'), dismissed('https://b.com/j/1', 2)];
      f.svc.setScores(a, { pay: 10 });
      const before = f.svc.detail(a).yourScores;
      f.clock.t += 1000;
      const [ea, eb] = [newest(a).id, newest(b).id];
      expect(f.svc.okRejected([{ jobId: a, eventId: ea }, { jobId: b, eventId: eb }])).toEqual({ cleared: 2 });
      const scoreRun = f.handle.db.select().from(runs).where(eq(runs.jobId, a)).all().find((r) => r.kind === 'score')!;
      expect(rows(a).filter((r) => r.kind === 'ok')).toEqual([expect.objectContaining({
        kind: 'ok', by: 'user', criterion: null, value: null, aiScore: 3, score: 10, scoreRunId: scoreRun.id, statusEventId: ea, at: new Date(f.clock.t),
      })]);
      expect(rows(b)).toEqual([expect.objectContaining({ kind: 'ok', statusEventId: eb, score: 2, aiScore: 2 })]);
      expect(listed()).toEqual([]);
      expect(status(a)).toMatchObject({ status: 'done', outcome: 'Abandoned' });
      expect(f.svc.detail(a).yourScores).toEqual(before); // I8
      expect(f.svc.detail(a).score).toBe(10);
    });

    it('OK of several items reads the status events once for the batch, and only of the items\' jobs (4-job fixture)', () => {
      const ids = [dismissed('https://a.com/j/1'), dismissed('https://b.com/j/1'), dismissed('https://c.com/j/1'), dismissed('https://d.com/j/1')];
      const items = ids.slice(0, 3).map((id) => ({ jobId: id, eventId: newest(id).id }));
      const reads: string[] = [];
      const prep = f.handle.sqlite.prepare.bind(f.handle.sqlite);
      const spy = vi.spyOn(f.handle.sqlite, 'prepare').mockImplementation(((sql: string) => {
        if (/^select .* from "status_events"/.test(sql)) reads.push(sql);
        return prep(sql);
      }) as typeof f.handle.sqlite.prepare);
      expect(f.svc.okRejected(items)).toEqual({ cleared: 3 });
      spy.mockRestore();
      expect(reads).toHaveLength(1);
      expect(reads[0]).toMatch(/"status_events"\."job_id" in \(\?, \?, \?\)/); // the three items' jobs, not the board
      expect(ids.map(kinds)).toEqual([['ok'], ['ok'], ['ok'], []]);
    });

    it('a batch of 32,767 jobs reads their newest events in chunks, never past SQLite\'s bind limit; a job in the second chunk is found', () => {
      const [a, b, c, d] = [dismissed('https://a.com/j/1'), dismissed('https://b.com/j/1'), dismissed('https://c.com/j/1'), dismissed('https://d.com/j/1')];
      const ids = Array.from({ length: 32_767 }, (_, i) => 1_000_000 + i); // nonexistent jobs fill the binds
      [ids[0], ids[4999], ids[5000], ids[32_766]] = [a, d, b, c]; // first chunk, a chunk's last slot, second chunk, last chunk
      const got = (f.svc as unknown as { newestEventsOf: (ids: number[]) => Map<number, { id: number }> }).newestEventsOf(ids);
      expect([...got.keys()].sort((x, y) => x - y)).toEqual([a, b, c, d]);
      for (const id of [a, b, c, d]) expect(got.get(id)!.id).toBe(newest(id).id);
    });

    it('a stale event id is 409 and writes nothing', () => {
      const a = dismissed('https://a.com/j/1');
      conflict(() => f.svc.okRejected([{ jobId: a, eventId: newest(a).id - 1 }]), GONE);
      expect(rows(a)).toEqual([]);
    });

    it('OK all with one bad item (moved meanwhile) is 409 and writes no row for any item (3-job fixture)', () => {
      const [a, b, c] = [dismissed('https://a.com/j/1'), dismissed('https://b.com/j/1'), dismissed('https://c.com/j/1')];
      const items = [a, b, c].map((id) => ({ jobId: id, eventId: newest(id).id }));
      f.svc.setStatus(b, 'applied', 'user');
      conflict(() => f.svc.okRejected(items), GONE);
      expect([a, b, c].map(kinds)).toEqual([[], [], []]);
      expect(listed()).toEqual([[a, items[0].eventId], [c, items[2].eventId]].sort((x, y) => y[1] - x[1]));
    });

    it('a second OK on the same event, or the same item twice in one request, is 409 and writes nothing more', () => {
      const [a, b] = [dismissed('https://a.com/j/1'), dismissed('https://b.com/j/1')];
      const [ia, ib] = [{ jobId: a, eventId: newest(a).id }, { jobId: b, eventId: newest(b).id }];
      f.svc.okRejected([ia]);
      conflict(() => f.svc.okRejected([ia]), GONE);
      conflict(() => f.svc.okRejected([ib, ib]), GONE);
      expect([kinds(a), kinds(b)]).toEqual([['ok'], []]);
    });

    it('an outcome the user set on the Done job decides it: not listed, OK and Not right are 409; its neighbour stays (2-job fixture)', () => {
      const [a, b] = [dismissed('https://a.com/j/1'), dismissed('https://b.com/j/1')];
      const [ea, eb] = [newest(a).id, newest(b).id];
      f.svc.setStatus(a, 'done', 'user', { outcome: 'Rejected' });
      expect(newest(a).id).toBe(ea); // an outcome edit writes no event
      expect(listed()).toEqual([[b, eb]]);
      conflict(() => f.svc.okRejected([{ jobId: a, eventId: ea }]), GONE);
      conflict(() => f.svc.moveBack(a, ea), GONE);
      expect(status(a)).toMatchObject({ status: 'done', outcome: 'Rejected' });
      expect(kinds(a)).toEqual([]);
      f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned' }); // set back to the dismissal's own outcome: listed again
      expect(listed().map((r) => r[0]).sort()).toEqual([a, b].sort());
    });

    it("an event id of another job and an archived dismissal are 409; an unknown job is 404, even after a good item", () => {
      const [a, b] = [dismissed('https://a.com/j/1'), dismissed('https://b.com/j/1')];
      conflict(() => f.svc.okRejected([{ jobId: a, eventId: newest(b).id }]), GONE);
      expect(() => f.svc.okRejected([{ jobId: a, eventId: newest(a).id }, { jobId: 999, eventId: newest(b).id }])).toThrow(NotFoundException);
      f.svc.patch(b, { archived: true });
      conflict(() => f.svc.okRejected([{ jobId: b, eventId: newest(b).id }]), GONE);
      expect([kinds(a), kinds(b)]).toEqual([[], []]);
    });
  });

  describe('moved copies (I7, I11)', () => {
    const answers = (id: number) => f.handle.db.select().from(duplicateAnswers).where(eq(duplicateAnswers.jobId, id)).all();
    /** A copy of `of` the AI moved to Done on a match run it is `confidence` sure of. */
    const moved = (url: string, of: number, confidence = 90) => {
      const id = mk(url);
      const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(f.clock.t), outputJson: JSON.stringify({ copyOf: of, checked: [of], failed: false, confidence }) }).returning().get();
      f.clock.t += 1000;
      f.handle.db.update(jobs).set({ duplicateOf: of }).where(eq(jobs.id, id)).run(); // the flag the move left in place
      f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
      return { id, run: run.id, ev: newest(id).id };
    };
    /** The moved copies waiting for an answer: all sure here, so folded into their originals (backlog 289). */
    const awaiting = () => f.svc.list().folded?.filter((d) => d.waiting);
    const dups = () => awaiting()?.map((d) => [d.jobId, d.eventId, d.into.id, d.confidence]);

    /** A copy waiting in Needs your attention: flagged, stopped, its read done and its match run saying `of` at `confidence`. */
    const waiting = (url: string, of: number, out: object = { copyOf: of, checked: [of], failed: false, confidence: 70 }) => {
      const id = mk(url);
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: 'Staff Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null } });
      const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(f.clock.t), outputJson: JSON.stringify(out) }).returning().get();
      f.handle.db.update(jobs).set({ duplicateOf: of }).where(eq(jobs.id, id)).run();
      return { id, run: run.id };
    };

    it('a moved copy carries its move and confidence on the list and the detail, also after OK; a copy answered Not the same, and a score dismissal, carry none', () => {
      const orig = mk('https://o.com/j/1');
      const [a, b] = [moved('https://a.com/j/1', orig, 88), moved('https://b.com/j/1', orig, 95)];
      const s = dismissed('https://s.com/j/1');
      const mv = (id: number) => f.svc.summariesOf([id])[0].moved;
      expect([mv(a.id), mv(b.id), mv(s)]).toEqual([{ eventId: a.ev, confidence: 88 }, { eventId: b.ev, confidence: 95 }, undefined]);
      f.svc.okRejected([{ jobId: a.id, eventId: a.ev }]);
      expect(mv(a.id)).toEqual({ eventId: a.ev, confidence: 88 });
      expect(f.svc.detail(a.id).moved).toEqual({ eventId: a.ev, confidence: 88 });
      f.svc.dupAnswer(b.id, false, b.ev);
      expect(mv(b.id)).toBeUndefined();
    });
    it('a moved copy whose outcome the user changed is not listed and carries no move; an archived one keeps its move but is not listed', () => {
      const orig = mk('https://o.com/j/1');
      const [kept, changed, archived] = [moved('https://a.com/j/1', orig), moved('https://b.com/j/1', orig), moved('https://c.com/j/1', orig)];
      f.handle.db.update(jobs).set({ outcome: 'Rejected' }).where(eq(jobs.id, changed.id)).run();
      f.svc.patch(archived.id, { archived: true });
      const mv = (id: number) => f.svc.summariesOf([id])[0].moved;
      expect([mv(kept.id), mv(changed.id), mv(archived.id)]).toEqual([{ eventId: kept.ev, confidence: 90 }, undefined, { eventId: archived.ev, confidence: 90 }]);
      expect(dups()).toEqual([[kept.id, kept.ev, orig, 90]]);
    });
    it('list() reads answers and match runs once, however many copies were moved', () => {
      const orig = mk('https://o.com/j/1');
      const reads = (n: number) => {
        for (let i = 0; i < n; i++) moved(`https://m${n}-${i}.com/j/1`, orig);
        const seen: string[] = [];
        const prepare = f.handle.sqlite.prepare.bind(f.handle.sqlite) as (q: string) => unknown;
        const spy = vi.spyOn(f.handle.sqlite, 'prepare').mockImplementation(((q: string) => (seen.push(q), prepare(q))) as never);
        f.svc.list();
        spy.mockRestore();
        return { answers: seen.filter((q) => q.includes('"duplicate_answers"')).length, events: seen.filter((q) => q.includes('"status_events"')).length, runs: seen.filter((q) => q.includes('from "runs"')).length };
      };
      const one = reads(1);
      const many = reads(4);
      expect(many).toEqual(one);
    });
    it('a stopped copy whose original was judged different shows that verdict, reason and confidence; a same verdict shows none', () => {
      const orig = mk('https://o.com/j/1');
      const d = waiting('https://a.com/j/1', orig, { copyOf: null, checked: [orig], failed: false, verdict: 'different', confidence: 30, reason: 'Other team' });
      const s = waiting('https://b.com/j/1', orig);
      const get = (id: number) => f.svc.list().jobs.find((j) => j.id === id)!;
      expect(get(d.id)).toMatchObject({ matchVerdict: 'different', matchConfidence: 30, matchReason: 'Other team' });
      expect(get(s.id)).toMatchObject({ matchConfidence: 70 });
      expect(get(s.id).matchVerdict).toBeUndefined();
      const other = waiting('https://c.com/j/1', orig, { copyOf: null, checked: [orig + 100], failed: false, verdict: 'different', confidence: 30, reason: 'x' }); // a verdict about another job
      expect(get(other.id).matchVerdict).toBeUndefined();
    });
    it('Not the same job on a copy waiting in attention records a same=0 answer for its match run; Apply anyway records none', () => {
      const orig = mk('https://o.com/j/1');
      const [a, b] = [waiting('https://a.com/j/1', orig), waiting('https://b.com/j/1', orig)];
      f.svc.notDuplicate(a.id);
      expect(answers(a.id)).toEqual([expect.objectContaining({ runId: a.run, same: false })]);
      f.svc.applyAgain(b.id, true);
      expect(answers(b.id)).toEqual([]);
    });
    it('a copy flagged by the exact title whose newest match found no same job records the answer; a second Not the same job adds none', () => {
      const orig = mk('https://o.com/j/1');
      const none = waiting('https://a.com/j/1', orig, { copyOf: null, checked: [orig], failed: false, verdict: 'different', confidence: 30, reason: 'r' });
      f.svc.notDuplicate(none.id);
      expect(answers(none.id)).toEqual([expect.objectContaining({ runId: none.run, otherId: orig, same: false })]);
      expect(() => f.svc.notDuplicate(none.id)).toThrow('not marked as a possible duplicate');
      expect(answers(none.id)).toHaveLength(1);
    });
    it('Not the same job on a flagged Done copy the AI did not move clears the flag and queues nothing', () => {
      const orig = mk('https://o.com/j/1');
      const w = waiting('https://a.com/j/1', orig);
      f.svc.setStatus(w.id, 'done', 'user', { outcome: 'Abandoned' }); // the user put it in Done: no move event of the AI's
      const queued: string[] = [];
      f.enq.enqueue = (_id: number, kind: string) => (queued.push(kind), 0);
      f.enq.flagExact = () => queued.push('flagExact') as never;
      f.svc.notDuplicate(w.id);
      expect([status(w.id).duplicateOf, status(w.id).status, queued]).toEqual([null, 'done', []]);
    });
    it('Not the same job on a flagged Inbox job (not waiting in attention) records the answer too', () => {
      const orig = mk('https://o.com/j/1');
      const w = waiting('https://a.com/j/1', orig);
      f.handle.db.update(jobs).set({ status: 'ingested' }).where(eq(jobs.id, w.id)).run(); // in the Inbox, not stopped
      f.svc.notDuplicate(w.id);
      expect(answers(w.id).map((a) => a.same)).toEqual([false]);
    });
    it('a moved copy answered Not the same job still has exactly one answer row (the answer path does not double it)', () => {
      const orig = mk('https://o.com/j/1');
      const m = moved('https://a.com/j/1', orig);
      f.svc.notDuplicate(m.id);
      expect(answers(m.id)).toEqual([expect.objectContaining({ runId: m.run, same: false })]);
    });

    const listChanged = (act: () => unknown) => expect(act).toThrow(copy.copies.listChanged);
    describe('Undo of "Different job" on a waiting copy', () => {
      const setup = () => {
        const orig = mk('https://o.com/j/1');
        const w = waiting('https://a.com/j/1', orig);
        f.svc.notDuplicate(w.id);
        f.cancelled.length = 0;
        return { orig, id: w.id };
      };
      const state = (id: number) => { const j = status(id); return [j.status, j.duplicateOf, j.notDuplicates, events(id).length]; };

      it('flags it again, takes the answer back and cuts its queued steps only; a second Undo is refused', () => {
        const { orig, id } = setup();
        const step = (kind: string, state: string) => f.handle.db.insert(runs).values({ jobId: id, kind, state, createdAt: new Date(f.clock.t) }).returning().get().id;
        const steps = [step('screen', 'queued'), step('research', 'running'), step('score', 'queued'), step('posts', 'queued'), step('match', 'queued')];
        f.svc.undoNotDuplicate(id, [orig]);
        // a queued match: the flag is written over it and nothing is cut
        expect([state(id), answers(id), f.cancelled]).toEqual([['initialized', orig, null, 0], [], []]);
        expect(steps.map((r) => f.handle.db.select().from(runs).where(eq(runs.id, r)).get()!.state)).toEqual(['queued', 'running', 'queued', 'queued', 'queued']);
        listChanged(() => f.svc.undoNotDuplicate(id, [orig]));
      });
      it('with no live match, cuts the queued steps and leaves a running one', () => {
        const { orig, id } = setup();
        const step = (kind: string, state: string) => f.handle.db.insert(runs).values({ jobId: id, kind, state, createdAt: new Date(f.clock.t) }).returning().get().id;
        const steps = [step('screen', 'queued'), step('research', 'running'), step('score', 'queued'), step('posts', 'queued')];
        f.svc.undoNotDuplicate(id, [orig]);
        expect(steps.map((r) => f.handle.db.select().from(runs).where(eq(runs.id, r)).get()!.state)).toEqual(['superseded', 'running', 'superseded', 'superseded']);
        expect(f.cancelled).toEqual([]);
      });
      it('also once it has reached the Inbox on its own', () => {
        const { orig, id } = setup();
        f.svc.markIngested(id);
        f.svc.undoNotDuplicate(id, [orig]);
        expect(state(id)).toEqual(['initialized', orig, null, 0]);
      });
      it('is refused once the person moved the job, or for another job than the one dismissed', () => {
        const { orig, id } = setup();
        listChanged(() => f.svc.undoNotDuplicate(id, [orig + 100]));
        f.svc.markIngested(id);
        f.svc.setStatus(id, 'snoozed', 'user');
        bad(() => f.svc.undoNotDuplicate(id, [orig]), copy.rejected.undoRefused);
        expect(status(id).status).toBe('snoozed');
      });
      it('is refused past ten minutes', () => {
        const { orig, id } = setup();
        f.clock.t += 10 * 60_000 + 1;
        bad(() => f.svc.undoNotDuplicate(id, [orig]), 'Too late to undo that.');
      });

      const read = { companyName: 'Acme', positionTitle: 'Staff Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null };
      /** The pair as the judge reads it (the original has a read too), with a reason on the first verdict. */
      const judged = () => {
        const orig = mk('https://o.com/j/1');
        seedRun(f, { jobId: orig, kind: 'read', state: 'done', output: read });
        const w = waiting('https://a.com/j/1', orig, { copyOf: orig, checked: [orig], failed: false, confidence: 70, reason: 'Same team' });
        return { orig, id: w.id, run: w.run };
      };
      /** The match the dismissal queued, at `state`. */
      const second = (jobId: number, state: string, out?: object) =>
        f.handle.db.insert(runs).values({ jobId, kind: 'match', intent: 'resume', state, createdAt: new Date(f.clock.t), outputJson: out ? JSON.stringify(out) : null }).returning().get().id;
      const stateOf = (run: number) => f.handle.db.select().from(runs).where(eq(runs.id, run)).get()!;
      const note = (id: number) => { const s = f.svc.list().jobs.find((j) => j.id === id)!; return [s.matchConfidence, s.matchReason]; };
      const lessons = () => matchExamples(f.handle.db, 'Acme').map((x) => x.same);
      const nothing = (orig: number) => ({ copyOf: null, checked: [orig + 100], failed: false });

      it.each(['queued', 'running'])('the second match still %s: the answer goes, the note is back, Same records', (at) => {
        const { orig, id, run } = judged();
        f.svc.notDuplicate(id);
        const later = second(id, at);
        f.cancelled.length = 0;
        f.svc.undoNotDuplicate(id, [orig]);
        expect([answers(id), lessons(), note(id)]).toEqual([[], [], [70, 'Same team']]);
        expect([f.cancelled, stateOf(later).state]).toEqual([[], at]); // a queued match stays; a running one is restarted with its verdicts reused
        f.svc.sameCopy(id);
        expect([answers(id).map((a) => [a.runId, a.same]), lessons()]).toEqual([[[run, true]], [true]]);
      });
      it.each(['done', 'failed'])('the second match %s: it is left as it is; the answer goes and the flag comes back', (at) => {
        const { orig, id, run } = judged();
        expect([answers(id), lessons()]).toEqual([[], []]);
        f.svc.notDuplicate(id);
        const later = second(id, at, nothing(orig));
        expect([answers(id).map((a) => a.same), lessons()]).toEqual([[false], [false]]);
        f.svc.markIngested(id);
        f.svc.undoNotDuplicate(id, [orig]);
        expect([answers(id), lessons(), status(id).duplicateOf, status(id).status]).toEqual([[], [], orig, 'initialized']);
        expect([stateOf(run).state, stateOf(later).state]).toEqual(['done', at]);
        f.svc.sameCopy(id);
        // a done later match never looked at the original: no answer row on it
        expect(answers(id).map((a) => [a.runId, a.same])).toEqual(at === 'done' ? [] : [[run, true]]);
      });
      it('a later match found another copy and flagged it: Undo puts the first flag back and leaves that match', () => {
        const { orig, id } = judged();
        const x = mk('https://x.com/j/1');
        f.svc.notDuplicate(id);
        const later = second(id, 'done', { copyOf: x, checked: [x], failed: false, confidence: 95, reason: 'Other' });
        f.handle.db.update(jobs).set({ duplicateOf: x }).where(eq(jobs.id, id)).run(); // as complete() flags it
        f.svc.undoNotDuplicate(id, [orig]);
        expect([status(id).duplicateOf, answers(id), stateOf(later).state]).toEqual([orig, [], 'done']);
      });

      const applyRun = (jobId: number, state: string) => f.handle.db.insert(applyRuns)
        .values({ jobId, state, createdAt: new Date(f.clock.t), startedAt: new Date(f.clock.t), endedAt: ['submitted', 'closed'].includes(state) ? new Date(f.clock.t) : null }).run();
      const SENT = 'An application may have been sent since, so the job stays in your Inbox.';

      it.each(['confirm', 'submitting', 'submitted'])('stays once an apply run after the answer is %s', (at) => {
        const { orig, id } = setup();
        f.svc.markIngested(id);
        f.clock.t += 1000;
        applyRun(id, at);
        bad(() => f.svc.undoNotDuplicate(id, [orig]), SENT);
        expect([status(id).status, answers(id).length]).toEqual(['ingested', 1]);
      });
      it('with no answer recorded it counts from the arrival in the Inbox', () => {
        const orig = mk('https://o.com/j/1');
        const w = waiting('https://a.com/j/1', orig, { copyOf: null, checked: [orig], failed: false });
        f.svc.notDuplicate(w.id);
        f.svc.markIngested(w.id);
        applyRun(w.id, 'confirm');
        bad(() => f.svc.undoNotDuplicate(w.id, [orig]), SENT);
      });
      it('is taken after a run that ended without sending, and after one sent before the answer', () => {
        const orig = mk('https://o.com/j/1');
        const w = waiting('https://a.com/j/1', orig);
        applyRun(w.id, 'submitted');
        f.clock.t += 1000;
        f.svc.notDuplicate(w.id);
        f.svc.markIngested(w.id);
        applyRun(w.id, 'closed');
        f.svc.undoNotDuplicate(w.id, [orig]);
        expect(status(w.id).status).toBe('initialized');
      });
    });

    it('each moved copy is listed once with its original and confidence; a score dismissal is not, and the score list is unchanged', () => {
      const orig = mk('https://o.com/j/1');
      const [a, b] = [moved('https://a.com/j/1', orig, 88), moved('https://b.com/j/1', orig, 95)];
      const s = dismissed('https://s.com/j/1');
      expect(dups()).toEqual([[b.id, b.ev, orig, 95], [a.id, a.ev, orig, 88]]);
      expect(listed()).toEqual([[s, newest(s).id]]);
      expect(awaiting()?.[0].at).toBe(new Date(f.clock.t).toISOString());
    });

    it('a note of "duplicate" without dup_run is not listed; no moved copy leaves the field out', () => {
      const id = mk('https://a.com/j/1');
      f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate' });
      expect(f.svc.list().duplicates).toBeUndefined();
    });

    it.each([['no original', '{}'], ['no confidence', JSON.stringify({ copyOf: 1, checked: [1], failed: false })], ['a null original', JSON.stringify({ copyOf: null, checked: [], failed: false, confidence: 90 })]])('a copy whose match run has %s is not listed', (_n, outputJson) => {
      const id = mk('https://a.com/j/1');
      const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(f.clock.t), outputJson }).returning().get();
      f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
      expect(f.svc.list().duplicates).toBeUndefined();
    });

    it('OK writes one answer row and no rating row, and the copy leaves the list; same:true writes same=1, OK all without same writes null (3-job fixture)', () => {
      const orig = mk('https://o.com/j/1');
      const [a, b, c] = ['https://a.com/j/1', 'https://b.com/j/1', 'https://c.com/j/1'].map((u) => moved(u, orig));
      expect(f.svc.okRejected([{ jobId: a.id, eventId: a.ev }, { jobId: b.id, eventId: b.ev, same: true }])).toEqual({ cleared: 2 });
      expect(answers(a.id)).toEqual([expect.objectContaining({ runId: a.run, same: null, at: new Date(f.clock.t) })]);
      expect(answers(b.id)).toEqual([expect.objectContaining({ runId: b.run, same: true })]);
      expect([a, b, c].map((x) => kinds(x.id))).toEqual([[], [], []]);
      expect(dups()).toEqual([[c.id, c.ev, orig, 90]]);
    });

    it('a mixed batch writes the rating signal for the score item and the answer for the copy, in one go', () => {
      const orig = mk('https://o.com/j/1');
      const cp = moved('https://a.com/j/1', orig);
      const s = dismissed('https://s.com/j/1');
      expect(f.svc.okRejected([{ jobId: s, eventId: newest(s).id }, { jobId: cp.id, eventId: cp.ev }])).toEqual({ cleared: 2 });
      expect([kinds(s), kinds(cp.id), answers(cp.id).length]).toEqual([['ok'], [], 1]);
    });

    it('a stale second OK is 409 and writes no row; so is a copy answered earlier in the same batch', () => {
      const orig = mk('https://o.com/j/1');
      const cp = moved('https://a.com/j/1', orig);
      f.svc.okRejected([{ jobId: cp.id, eventId: cp.ev }]);
      conflict(() => f.svc.okRejected([{ jobId: cp.id, eventId: cp.ev, same: true }]), GONE);
      const c2 = moved('https://b.com/j/1', orig);
      conflict(() => f.svc.okRejected([{ jobId: c2.id, eventId: c2.ev }, { jobId: c2.id, eventId: c2.ev }]), GONE);
      expect([answers(cp.id).length, answers(c2.id).length]).toEqual([1, 0]);
    });

    it('a bad item fails the whole batch: the other copy and the score item get no row (3-job fixture)', () => {
      const orig = mk('https://o.com/j/1');
      const [a, b] = [moved('https://a.com/j/1', orig), moved('https://b.com/j/1', orig)];
      const s = dismissed('https://s.com/j/1');
      f.svc.setStatus(b.id, 'applied', 'user'); // moved on: no longer listed
      conflict(() => f.svc.okRejected([{ jobId: a.id, eventId: a.ev }, { jobId: s, eventId: newest(s).id }, { jobId: b.id, eventId: b.ev }]), GONE);
      expect([answers(a.id), answers(b.id), kinds(s)]).toEqual([[], [], []]);
    });

    it('the eventId must be the move event; a copy given an older event id is 409 and writes nothing', () => {
      const orig = mk('https://o.com/j/1');
      const cp = moved('https://a.com/j/1', orig);
      conflict(() => f.svc.okRejected([{ jobId: cp.id, eventId: cp.ev - 1 }]), GONE);
      expect(answers(cp.id)).toEqual([]);
    });

    it('an archived copy is not listed and cannot be OKd', () => {
      const orig = mk('https://o.com/j/1');
      const cp = moved('https://a.com/j/1', orig);
      f.handle.db.update(jobs).set({ archivedAt: new Date(f.clock.t) }).where(eq(jobs.id, cp.id)).run();
      expect(f.svc.list().duplicates).toBeUndefined();
      conflict(() => f.svc.okRejected([{ jobId: cp.id, eventId: cp.ev }]), GONE);
    });

    it('moveBack and undoMoveBack on a moved copy are 400, and nothing changes', () => {
      const orig = mk('https://o.com/j/1');
      const cp = moved('https://a.com/j/1', orig);
      bad(() => f.svc.moveBack(cp.id, cp.ev), 'A moved copy is answered with Same job or Different job, not moved back.');
      bad(() => f.svc.undoMoveBack(cp.id), 'Nothing to undo.');
      expect(status(cp.id)).toMatchObject({ status: 'done', outcome: 'Abandoned' });
      expect(dups()).toEqual([[cp.id, cp.ev, orig, 90]]);
    });

    it('a user move of a moved copy back to To decide (Done -> ingested) is 400, whether listed or already OKd; an outcome-edited copy is unaffected', () => {
      const orig = mk('https://o.com/j/1');
      const [cp, okd, other] = [moved('https://a.com/j/1', orig), moved('https://b.com/j/1', orig), moved('https://c.com/j/1', orig)];
      f.svc.okRejected([{ jobId: okd.id, eventId: okd.ev }]);
      const MSG = 'A moved copy is answered with Same job or Different job, not moved back.';
      bad(() => f.svc.setStatus(cp.id, 'ingested', 'user'), MSG);
      bad(() => f.svc.setStatus(okd.id, 'ingested', 'user'), MSG);
      expect([status(cp.id).status, status(okd.id).status]).toEqual(['done', 'done']);
      expect(newest(cp.id).id).toBe(cp.ev);
      f.svc.setStatus(other.id, 'done', 'user', { outcome: 'Rejected' }); // the user's own outcome edit: no longer the AI's move
      f.svc.setStatus(other.id, 'ingested', 'user');
      expect(status(other.id).status).toBe('ingested');
    });

    it('same:true on a Low score item is 400 and the batch writes nothing (2-item fixture)', () => {
      const orig = mk('https://o.com/j/1');
      const cp = moved('https://a.com/j/1', orig);
      const s = dismissed('https://s.com/j/1');
      bad(() => f.svc.okRejected([{ jobId: cp.id, eventId: cp.ev }, { jobId: s, eventId: newest(s).id, same: true }]), 'Only a moved copy can be answered the same job.');
      expect([answers(cp.id), kinds(s)]).toEqual([[], []]);
    });

    it("another job's move event sent to moveBack is today's 409, not the moved-copy 400", () => {
      const orig = mk('https://o.com/j/1');
      const cp = moved('https://a.com/j/1', orig);
      const s = dismissed('https://s.com/j/1');
      conflict(() => f.svc.moveBack(s, cp.ev), GONE);
    });

    describe('an answer names the job it answers (other_id, backlog 200)', () => {
      const others = (id: number) => answers(id).map((a) => [a.otherId, a.same]);
      /** An answer on the same run about another look-alike `x`. */
      const elsewhere = (jobId: number, runId: number, x: number, same: boolean) => f.handle.db.insert(duplicateAnswers).values({ jobId, runId, otherId: x, same, at: new Date(f.clock.t) }).run();
      const two = () => [mk('https://o.com/j/1'), mk('https://x.com/j/1')];

      it('OK, the two answers, Same and Not the same job each store the flagged job', () => {
        const [orig] = two();
        const [ok, no] = [moved('https://a.com/j/1', orig), moved('https://b.com/j/1', orig)];
        const [same, diff] = [waiting('https://c.com/j/1', orig), waiting('https://d.com/j/1', orig)];
        f.svc.okRejected([{ jobId: ok.id, eventId: ok.ev }]);
        f.svc.dupAnswer(no.id, false, no.ev);
        f.svc.sameCopy(same.id);
        f.svc.notDuplicate(diff.id);
        expect([ok, no, same, diff].map((c) => others(c.id))).toEqual([[[orig, null]], [[orig, false]], [[orig, true]], [[orig, false]]]);
      });
      it('an answer about another look leaves a moved copy listed; the flagged one, or a legacy null row, answers it', () => {
        const [orig, x] = two();
        const [m, legacy] = [moved('https://a.com/j/1', orig), moved('https://b.com/j/1', orig)];
        const listed = () => (awaiting() ?? []).map((d) => d.jobId).sort();
        elsewhere(m.id, m.run, x, false);
        expect(listed()).toEqual([m.id, legacy.id].sort());
        f.svc.okRejected([{ jobId: m.id, eventId: m.ev }]);
        expect(listed()).toEqual([legacy.id]);
        f.handle.db.insert(duplicateAnswers).values({ jobId: legacy.id, runId: legacy.run, same: false, at: new Date(f.clock.t) }).run();
        expect(listed()).toEqual([]);
      });
      it('Undo OK takes back the OK of the flagged job, not a newer answer about another look', () => {
        const [orig, x] = two();
        const m = moved('https://a.com/j/1', orig);
        f.svc.okRejected([{ jobId: m.id, eventId: m.ev }]);
        elsewhere(m.id, m.run, x, false);
        f.svc.undoOk([{ jobId: m.id, eventId: m.ev }]);
        expect(others(m.id)).toEqual([[x, false]]);
      });
      it('Undo of an answer takes back its own row, not a newer one about another look', () => {
        const [orig, x] = two();
        const m = moved('https://a.com/j/1', orig);
        seedRun(f, { jobId: m.id, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] } }); // the chain has a step left after the answer
        f.svc.dupAnswer(m.id, false, m.ev);
        elsewhere(m.id, m.run, x, true);
        f.svc.undoDupAnswer(m.id, m.ev);
        expect([others(m.id), status(m.id).status]).toEqual([[[x, true]], 'done']);
      });
      it('Undo OK takes back an OK stored before other_id (a legacy row is about the run\'s copyOf)', () => {
        const [orig] = two();
        const m = moved('https://a.com/j/1', orig);
        f.handle.db.insert(duplicateAnswers).values({ jobId: m.id, runId: m.run, same: null, at: new Date(f.clock.t) }).run();
        f.svc.undoOk([{ jobId: m.id, eventId: m.ev }]);
        expect(answers(m.id)).toEqual([]);
      });
      it('an answer about another look neither blocks Same nor Not the same job', () => {
        const [orig, x] = two();
        const [same, diff] = [waiting('https://a.com/j/1', orig), waiting('https://b.com/j/1', orig)];
        elsewhere(same.id, same.run, x, false);
        elsewhere(diff.id, diff.run, x, false);
        f.svc.sameCopy(same.id);
        f.svc.notDuplicate(diff.id);
        expect([others(same.id), others(diff.id)]).toEqual([[[x, false], [orig, true]], [[x, false], [orig, false]]]);
      });
      it('Not the same job after Same is refused (Undo comes first) and appends nothing', () => {
        const [orig, x] = two();
        const w = waiting('https://a.com/j/1', orig);
        f.svc.sameCopy(w.id);
        elsewhere(w.id, w.run, x, false);
        expect(() => f.svc.notDuplicate(w.id)).toThrow(ConflictException);
        expect(others(w.id)).toEqual([[orig, true], [x, false]]);
      });
      it('Undo of Not the same job takes back its own row, not a newer one about another look', () => {
        const [orig, x] = two();
        const w = waiting('https://a.com/j/1', orig);
        f.svc.notDuplicate(w.id);
        elsewhere(w.id, w.run, x, false);
        f.svc.undoNotDuplicate(w.id, [orig]);
        expect(others(w.id)).toEqual([[x, false]]);
      });
    });

    describe('answers and their Undo (I5, I10, I15, I16)', () => {
      const MOVED_ON = "Can't undo: this job has moved on";
      const state = (id: number) => { const j = status(id); return [j.status, j.outcome, j.duplicateOf, j.notDuplicates, j.applyAgainAt]; };
      const evs = (id: number) => events(id).map((e) => `${e.fromStatus}>${e.toStatus}`);
      const sames = (id: number) => answers(id).map((a) => a.same);
      const setup = (n = 1) => {
        const orig = mk('https://o.com/j/1');
        const cps = Array.from({ length: n }, (_x, i) => moved(`https://c${i}.com/j/1`, orig));
        for (const c of cps) seedRun(f, { jobId: c.id, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: `Eng ${c.id}`, location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] } }); // a read (each its own role), so the chain has a step left after the answer
        return { orig, ...cps[0], cps };
      };

      it('Not the same job: a false answer, back to initialized, flag cleared; Undo puts back the move exactly (2-copy fixture)', () => {
        const { orig, id, ev, cps } = setup(2);
        const other = cps[1];
        const before = state(id);
        f.svc.dupAnswer(id, false, ev);
        expect(sames(id)).toEqual([false]);
        expect(evs(id).slice(-1)).toEqual(['done>initialized']);
        expect(state(id)).toEqual(['initialized', null, null, [orig], null]);
        f.clock.t += 1000;
        f.cancelled.length = 0;
        f.svc.undoDupAnswer(id, ev);
        expect(state(id)).toEqual(before);
        expect(status(id).duplicateOf).toBe(orig); // a restore with the wrong original goes red
        expect([answers(id), allEvents(id).at(-1)?.id]).toEqual([[], ev]);
        expect(awaiting()?.map((d) => d.jobId).sort()).toEqual([id, other.id].sort());
        expect(f.cancelled).toContain(id);
        expect([answers(other.id), state(other.id)[0]]).toEqual([[], 'done']);
      });

      it('Same job, apply anyway: a true answer and Apply anyway on; Undo clears it', () => {
        const { id, ev } = setup();
        f.svc.dupAnswer(id, true, ev);
        expect([sames(id), status(id).status, status(id).applyAgainAt !== null]).toEqual([[true], 'initialized', true]);
        f.clock.t += 1000;
        f.svc.undoDupAnswer(id, ev);
        expect([state(id)[0], status(id).applyAgainAt, answers(id)]).toEqual(['done', null, []]);
      });

      it('Undo after a screen finished (no event) restores; after the chain reached the Inbox (an event) it is refused and nothing changes', () => {
        const { id, ev } = setup();
        f.svc.dupAnswer(id, false, ev);
        seedRun(f, { jobId: id, kind: 'screen', state: 'done', output: { obviousMisfit: false, reason: '' } });
        const afterAnswer = [state(id), evs(id)];
        f.svc.undoDupAnswer(id, ev);
        expect(status(id).status).toBe('done');
        f.svc.dupAnswer(id, false, ev);
        f.svc.markIngested(id);
        expect(evs(id).slice(-1)).toEqual(['initialized>ingested']);
        const before = [state(id), evs(id), answers(id)];
        bad(() => f.svc.undoDupAnswer(id, ev), MOVED_ON);
        expect([state(id), evs(id), answers(id)]).toEqual(before);
        expect(afterAnswer[1]).toEqual(evs(id).slice(0, -1));
      });

      it('OK, Not the same job, Undo: the OK is the answer again, the copy not listed; Undo OK then lists it', () => {
        const { id, ev, run } = setup();
        f.svc.okRejected([{ jobId: id, eventId: ev }]);
        f.svc.dupAnswer(id, false, ev); // allowed after an OK
        f.clock.t += 1000;
        f.svc.undoDupAnswer(id, ev);
        expect([sames(id), status(id).status, awaiting()]).toEqual([[null], 'done', []]);
        expect(answers(id)[0].runId).toBe(run);
        f.svc.undoOk([{ jobId: id, eventId: ev }]);
        expect([answers(id), awaiting()?.map((d) => d.jobId)]).toEqual([[], [id]]);
      });

      it('an archived copy cannot be answered or undone; the neighbour is untouched', () => {
        const { id, ev, cps } = setup(2);
        f.svc.dupAnswer(id, false, ev);
        f.svc.patch(id, { archived: true });
        const before = [state(id), answers(id)];
        bad(() => f.svc.undoDupAnswer(id, ev), MOVED_ON);
        expect([state(id), answers(id)]).toEqual(before);
        f.svc.patch(id, { archived: false });
        f.svc.undoDupAnswer(id, ev);
        f.svc.patch(id, { archived: true });
        bad(() => f.svc.dupAnswer(id, false, ev), 'Restore the job first');
        expect([answers(id), answers(cps[1].id)]).toEqual([[], []]);
      });

      it('a stale or foreign event id, or a job that is not a moved copy, is 409 and writes nothing', () => {
        const { id, ev, cps } = setup(2);
        conflict(() => f.svc.dupAnswer(id, false, ev - 1), GONE);
        conflict(() => f.svc.dupAnswer(id, false, cps[1].ev), GONE);
        conflict(() => f.svc.dupAnswer(mk('https://z.com/j/1'), false, 1), GONE);
        expect([answers(id), state(id)[0]]).toEqual([[], 'done']);
      });

      it('a failure inside the answer rolls it all back and leaves the neighbour copy alone (2-copy fixture)', () => {
        const { id, ev, cps } = setup(2);
        f.handle.db.update(jobs).set({ duplicateOf: null }).where(eq(jobs.id, id)).run(); // nothing to clear or override
        for (const same of [false, true]) {
          bad(() => f.svc.dupAnswer(id, same, ev), same ? 'Nothing to re-apply: this job has no possible duplicate' : 'This job is not marked as a possible duplicate');
          expect([answers(id), state(id)[0], evs(id).slice(-1)]).toEqual([[], 'done', ['initialized>done']]);
        }
        f.svc.dupAnswer(cps[1].id, false, cps[1].ev);
        expect(answers(id)).toEqual([]);
      });

      /** The copy is re-flagged to `to` and the AI moves it to Done again, on a new match run. */
      const remove = (id: number, to: number) => {
        f.handle.db.update(jobs).set({ duplicateOf: to }).where(eq(jobs.id, id)).run();
        const r = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(f.clock.t), outputJson: JSON.stringify({ copyOf: to, checked: [to], failed: false, confidence: 95 }) }).returning().get();
        f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: r.id });
        return newest(id).id;
      };

      it('I5: OK, Same job apply anyway, Undo of the OK is refused, then Undo of apply anyway restores and the OK is the answer again', () => {
        const { id, ev } = setup();
        f.svc.okRejected([{ jobId: id, eventId: ev, same: true }]);
        f.svc.dupAnswer(id, true, ev);
        bad(() => f.svc.undoOk([{ jobId: id, eventId: ev }]), MOVED_ON);
        expect(sames(id)).toEqual([true, true]);
        f.clock.t += 1000;
        f.svc.undoDupAnswer(id, ev);
        expect([status(id).status, status(id).applyAgainAt, sames(id), f.svc.list().duplicates]).toEqual(['done', null, [true], undefined]);
      });

      it('I16: Not the same job re-flags to C and the copy is moved again: the old Undo is "moved on", not "too late", and nothing changes', () => {
        const { id, ev } = setup();
        f.svc.dupAnswer(id, false, ev);
        const ev2 = remove(id, mk('https://cc.com/j/1'));
        const before = [state(id), evs(id), answers(id)];
        f.clock.t += 1000;
        bad(() => f.svc.undoDupAnswer(id, ev), MOVED_ON);
        expect([state(id), evs(id), answers(id), newest(id).id]).toEqual([...before, ev2]);
      });

      it("I16: the first toast's Undo cannot delete the answer given on the later move (to C); that one's own Undo works", () => {
        const { id, ev, orig } = setup();
        const c = mk('https://cc.com/j/1');
        f.svc.dupAnswer(id, false, ev);
        const ev2 = remove(id, c);
        f.svc.dupAnswer(id, false, ev2);
        f.clock.t += 1000;
        const before = [state(id), evs(id), answers(id)];
        bad(() => f.svc.undoDupAnswer(id, ev), MOVED_ON);
        expect([state(id), evs(id), answers(id)]).toEqual(before);
        f.svc.undoDupAnswer(id, ev2);
        expect([status(id).status, status(id).duplicateOf, sames(id)]).toEqual(['done', c, [false]]); // the earlier move's own answer stays
        expect(orig).not.toBe(c);
      });

      it('I16: OK all, Not the same job, Undo OK all is refused and the Not-the-same stays', () => {
        const { id, ev } = setup();
        f.svc.okRejected([{ jobId: id, eventId: ev }]);
        f.svc.dupAnswer(id, false, ev);
        bad(() => f.svc.undoOk([{ jobId: id, eventId: ev }]), MOVED_ON);
        expect([sames(id), status(id).status]).toEqual([[null, false], 'initialized']);
      });

      it('I16: Not the same job, re-flagged to C, Apply anyway: the first Undo is refused and Apply anyway is kept', () => {
        const { id, ev } = setup();
        const c = mk('https://cc.com/j/1');
        f.svc.dupAnswer(id, false, ev);
        f.handle.db.update(jobs).set({ duplicateOf: c }).where(eq(jobs.id, id)).run(); // the re-judge flagged C
        f.svc.applyAgain(id, true); // writes no status event
        f.clock.t += 1000;
        bad(() => f.svc.undoDupAnswer(id, ev), MOVED_ON);
        expect([status(id).applyAgainAt !== null, status(id).duplicateOf, sames(id)]).toEqual([true, c, [false]]);
      });

      it('a missing move event is 400, not 500', () => {
        const { id, ev } = setup();
        f.svc.dupAnswer(id, false, ev);
        f.handle.db.update(statusEvents).set({ dupRun: null }).where(eq(statusEvents.id, ev)).run();
        bad(() => f.svc.undoDupAnswer(id, ev), MOVED_ON);
        expect(answers(id)).toHaveLength(1);
      });

      it('a move whose run has no original is refused, nothing changes', () => {
        const { id, ev, run } = setup();
        f.svc.dupAnswer(id, false, ev);
        f.handle.db.update(runs).set({ outputJson: '{}' }).where(eq(runs.id, run)).run();
        bad(() => f.svc.undoDupAnswer(id, ev), MOVED_ON);
        expect([answers(id).length, status(id).status]).toEqual([1, 'initialized']);
      });

      it('Undo past UNDO_WINDOW is "Too late" and Undo with no answer is too', () => {
        const { id, ev } = setup();
        bad(() => f.svc.undoDupAnswer(id, ev), 'Too late to undo that.');
        f.svc.dupAnswer(id, false, ev);
        f.clock.t += 601_000;
        bad(() => f.svc.undoDupAnswer(id, ev), 'Too late to undo that.');
        expect(answers(id)).toHaveLength(1);
      });

      it('Undo of an OK after the window is "Too late"; a repeated Undo of an OK is too', () => {
        const { id, ev } = setup();
        f.svc.okRejected([{ jobId: id, eventId: ev }]);
        f.svc.undoOk([{ jobId: id, eventId: ev }]);
        bad(() => f.svc.undoOk([{ jobId: id, eventId: ev }]), 'Too late to undo that.');
        f.svc.okRejected([{ jobId: id, eventId: ev }]);
        f.clock.t += 601_000;
        bad(() => f.svc.undoOk([{ jobId: id, eventId: ev }]), 'Too late to undo that.');
        expect(answers(id)).toHaveLength(1);
      });

      it('I15: OK all over a Low score item and a copy, then Undo OK all, restores both; past the window restores neither', () => {
        const { id, ev } = setup();
        const s = dismissed('https://s.com/j/1');
        const items = [{ jobId: s, eventId: newest(s).id }, { jobId: id, eventId: ev }];
        f.svc.okRejected(items);
        expect([kinds(s), answers(id).length]).toEqual([['ok'], 1]);
        f.clock.t += 1000;
        expect(f.svc.undoOk(items)).toEqual({ restored: 2 });
        expect([kinds(s), answers(id).length]).toEqual([[], 0]);
        f.svc.okRejected(items);
        f.clock.t += 601_000;
        bad(() => f.svc.undoOk(items), 'Too late to undo that.');
        expect([kinds(s), answers(id).length]).toEqual([['ok'], 1]);
      });

      it('I15: a refused copy part leaves the Low score ok row in place, whichever item comes first', () => {
        const { id, ev } = setup();
        const s = dismissed('https://s.com/j/1');
        f.svc.okRejected([{ jobId: s, eventId: newest(s).id }, { jobId: id, eventId: ev }]);
        f.svc.dupAnswer(id, false, ev);
        for (const items of [[{ jobId: s, eventId: newest(s).id }, { jobId: id, eventId: ev }], [{ jobId: id, eventId: ev }, { jobId: s, eventId: newest(s).id }]]) {
          bad(() => f.svc.undoOk(items), MOVED_ON);
          expect([kinds(s), sames(id)]).toEqual([['ok'], [null, false]]);
        }
      });

      describe("today's buttons on a moved copy (I14, I16)", () => {
        it('Not the same job takes the answer path: back to initialized, a false row; a copy after OK keeps the OK row too', () => {
          const { orig, id, ev, cps } = setup(2);
          const ok = cps[1];
          f.svc.okRejected([{ jobId: ok.id, eventId: ok.ev }]);
          expect(f.svc.notDuplicate(id)).toBeUndefined();
          expect(f.svc.notDuplicate(ok.id)).toBeUndefined();
          expect([sames(id), state(id)]).toEqual([[false], ['initialized', null, null, [orig], null]]);
          expect(sames(ok.id)).toEqual([null, false]); // the answer after OK is what counts
          expect(evs(id).slice(-1)).toEqual(['done>initialized']);
        });

        it('a Done copy never reaches carryOn: no run is queued before the status leaves Done', () => {
          const { id } = setup();
          const queued = vi.spyOn(f.svc as unknown as { carryOn: () => void }, 'carryOn').mockImplementation(() => expect(status(id).status).toBe('initialized'));
          f.svc.notDuplicate(id);
          expect(queued).toHaveBeenCalledTimes(1);
        });

        it('apply-again on takes the answer path: a true row, Apply anyway on', () => {
          const { id, ev } = setup();
          expect(f.svc.applyAgain(id, true)).toBeUndefined();
          expect([sames(id), status(id).status, status(id).applyAgainAt !== null]).toEqual([[true], 'initialized', true]);
        });

        it.each([true, false])('apply-again off right after an answer (same %s) is that answer\'s Undo', (same) => {
          const { id, ev } = setup();
          f.svc.dupAnswer(id, same, ev);
          f.clock.t += 1000;
          expect(f.svc.applyAgain(id, false)).toBeUndefined();
          expect([state(id)[0], status(id).applyAgainAt, answers(id)]).toEqual(['done', null, []]);
          expect(allEvents(id).at(-1)?.id).toBe(ev);
        });

        it('I16: Not the same job, re-flagged to another original, Apply anyway on the new flag; apply-again off is 400 MOVED_ON and Apply anyway stays', () => {
          const { id, ev } = setup();
          const c = mk('https://c.com/j/1');
          f.svc.notDuplicate(id);
          f.handle.db.update(jobs).set({ duplicateOf: c }).where(eq(jobs.id, id)).run(); // the new flag, at 70: it writes no status event
          f.svc.applyAgain(id, true);
          expect(status(id).applyAgainAt).not.toBeNull();
          f.clock.t += 1000;
          bad(() => f.svc.applyAgain(id, false), MOVED_ON);
          expect([status(id).applyAgainAt !== null, sames(id), allEvents(id).at(-1)?.fromStatus, ev > 0]).toEqual([true, [false], 'done', true]);
        });

        it('apply-again off past the window is a 400 and never today\'s off: Apply anyway stays on', () => {
          const { id, ev } = setup();
          f.svc.dupAnswer(id, true, ev);
          f.clock.t += 601_000;
          bad(() => f.svc.applyAgain(id, false), 'Too late to undo that.');
          expect([sames(id), status(id).applyAgainAt !== null]).toEqual([[true], true]);
        });

        it('apply-again off on an archived answered copy is 400 MOVED_ON and writes nothing, the other copy untouched (2-copy fixture)', () => {
          const { id, ev, cps } = setup(2);
          f.svc.dupAnswer(id, true, ev);
          f.svc.dupAnswer(cps[1].id, true, cps[1].ev);
          f.svc.patch(id, { archived: true });
          bad(() => f.svc.applyAgain(id, false), MOVED_ON);
          expect([sames(id), status(id).applyAgainAt !== null, sames(cps[1].id)]).toEqual([[true], true, [true]]);
        });

        it('apply-again off after the job went on (newest event is not the answer\'s) is still today\'s off', () => {
          const { id, ev } = setup();
          f.svc.dupAnswer(id, true, ev);
          f.svc.markIngested(id);
          expect(f.svc.applyAgain(id, false)).toBeUndefined();
          expect([sames(id), status(id).applyAgainAt]).toEqual([[true], null]); // the answer stays; only the switch went off
        });

        it.each([['ingested', 'initialized'], ['done', 'applied']])('a newest event %s -> %s after the move is no answer\'s: today\'s off, and the move stays unanswered', (from, to) => {
          const { id } = setup();
          f.handle.db.insert(statusEvents).values({ jobId: id, fromStatus: from, toStatus: to, at: new Date(f.clock.t) }).run();
          f.handle.db.update(jobs).set({ applyAgainAt: new Date(f.clock.t) }).where(eq(jobs.id, id)).run();
          expect(f.svc.applyAgain(id, false)).toBeUndefined();
          expect([status(id).applyAgainAt, answers(id)]).toEqual([null, []]);
        });

        it('a job with a done -> initialized event that is no answer\'s keeps today\'s off', () => {
          const id = mk('https://p.com/j/1');
          f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' });
          f.svc.setStatus(id, 'initialized', 'system');
          f.handle.db.update(jobs).set({ applyAgainAt: new Date(f.clock.t) }).where(eq(jobs.id, id)).run();
          f.svc.applyAgain(id, false);
          expect(status(id).applyAgainAt).toBeNull();
        });
      });

      it('I10: Undo of apply anyway cancels what the answer queued (a screen)', () => {
        const { id, ev } = setup();
        f.svc.dupAnswer(id, true, ev);
        seedRun(f, { jobId: id, kind: 'screen', state: 'running' });
        f.cancelled.length = 0;
        f.clock.t += 1000;
        f.svc.undoDupAnswer(id, ev);
        expect(f.cancelled).toEqual([id]);
      });
    });

    describe('Same on a waiting copy', () => {
      const events = (id: number) => f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all();
      it('moves it to Done as a duplicate, keeps the flag, records a counted same=true answer the AI check learns from', () => {
        const orig = mk('https://o.com/j/1');
        seedRun(f, { jobId: orig, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: 'Staff Engineer', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null } });
        const w = waiting('https://a.com/j/1', orig);
        f.svc.sameCopy(w.id);
        expect(status(w.id)).toMatchObject({ status: 'done', outcome: 'Abandoned', duplicateOf: orig });
        // It says it is a "Same" answer, and offers no note to edit: the note is the app's word.
        expect(f.svc.detail(w.id)).toMatchObject({ ended: 'passed', sameCopy: true });
        expect(f.svc.detail(w.id).doneMove).toBeUndefined();
        expect(answers(w.id)).toEqual([expect.objectContaining({ runId: w.run, same: true })]);
        expect(matchExamples(f.handle.db, 'Acme')).toEqual([expect.objectContaining({ same: true })]);
      });
      it('Undo puts it back waiting in attention and takes the answer back', () => {
        const orig = mk('https://o.com/j/1');
        const w = waiting('https://a.com/j/1', orig);
        const { eventId } = f.svc.sameCopy(w.id);
        f.svc.undoMove(w.id, eventId);
        expect(status(w.id).status).toBe('initialized');
        expect(stoppedByFlag(status(w.id))).toBe(true);
        expect(answers(w.id)).toEqual([]);
      });
      it.each([
        ["the user's own move to Done", (id: number) => f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' }).eventId!, [false]],
      ] as const)('%s, then Different: Undo is refused, never bringing it back waiting without its flag', (_l, move, said) => {
        const orig = mk('https://o.com/j/1');
        const [w, other] = [waiting('https://a.com/j/1', orig), waiting('https://b.com/j/1', orig)];
        const eventId = move(w.id);
        f.svc.notDuplicate(w.id);
        const before = events(w.id);
        expect(() => f.svc.undoMove(w.id, eventId)).toThrow('Nothing to undo.');
        expect([status(w.id).status, answers(w.id).map((a) => a.same), events(w.id)]).toEqual(['done', said, before]);
        expect([status(other.id).status, stoppedByFlag(status(other.id))]).toEqual(['initialized', true]);
      });
      it("Undo of a move on a never-flagged job noted 'duplicate' still works with no flag", () => {
        const orig = mk('https://o.com/j/1');
        const other = waiting('https://b.com/j/1', orig);
        const plain = mk('https://a.com/j/1');
        const eventId = f.svc.setStatus(plain, 'done', 'user', { outcome: 'Abandoned', note: 'duplicate' }).eventId!;
        f.svc.undoMove(plain, eventId);
        expect([status(plain).status, stoppedByFlag(status(other.id))]).toEqual(['initialized', true]);
      });
      it('refuses an archived copy, an Inbox job, a moved copy and a plain job, writing nothing', () => {
        const orig = mk('https://o.com/j/1');
        const arch = waiting('https://a.com/j/1', orig);
        f.svc.patch(arch.id, { archived: true });
        const inbox = waiting('https://b.com/j/1', orig);
        f.handle.db.update(jobs).set({ status: 'ingested' }).where(eq(jobs.id, inbox.id)).run();
        const mv = moved('https://c.com/j/1', orig);
        const plain = mk('https://d.com/j/1');
        for (const id of [arch.id, inbox.id, mv.id, plain]) {
          const before = [events(id).length, answers(id).length, status(id).status];
          expect(() => f.svc.sameCopy(id)).toThrow(BadRequestException);
          expect([events(id).length, answers(id).length, status(id).status]).toEqual(before);
        }
      });
      it('a copy whose newest match found no same job moves to Done and records the Same', () => {
        const orig = mk('https://o.com/j/1');
        const w = waiting('https://a.com/j/1', orig, { copyOf: null, checked: [orig], failed: false, verdict: 'different', confidence: 30, reason: 'r' });
        f.svc.sameCopy(w.id);
        expect(status(w.id).status).toBe('done');
        expect(answers(w.id).map((a) => [a.otherId, a.same])).toEqual([[orig, true]]);
      });
      it('Different on a copy the user said Same to waits for its Undo; then the AI check learns the pair as different', () => {
        const orig = mk('https://o.com/j/1');
        seedRun(f, { jobId: orig, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: 'Staff Engineer', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null } });
        const w = waiting('https://a.com/j/1', orig);
        const { eventId } = f.svc.sameCopy(w.id);
        f.clock.t += 1000;
        expect(() => f.svc.notDuplicate(w.id)).toThrow(ConflictException);
        f.svc.undoMove(w.id, eventId);
        f.svc.notDuplicate(w.id);
        expect(answers(w.id).map((a) => a.same)).toEqual([false]);
        expect(matchExamples(f.handle.db, 'Acme')).toEqual([expect.objectContaining({ same: false })]);
      });
      it('Same cancels the job\'s queued and running AI work once; a refused Same does not', () => {
        const orig = mk('https://o.com/j/1');
        const w = waiting('https://a.com/j/1', orig);
        expect(() => f.svc.sameCopy(orig)).toThrow(BadRequestException);
        expect(f.cancelled).toEqual([]);
        f.svc.sameCopy(w.id);
        expect(f.cancelled).toEqual([w.id]);
      });
      it('is all or nothing: a failing answer insert leaves the status and its events alone', () => {
        const orig = mk('https://o.com/j/1');
        const w = waiting('https://a.com/j/1', orig);
        f.handle.sqlite.exec("CREATE TRIGGER no_answers BEFORE INSERT ON duplicate_answers BEGIN SELECT RAISE(ABORT, 'x'); END");
        const n = events(w.id).length;
        expect(() => f.svc.sameCopy(w.id)).toThrow();
        expect([status(w.id).status, events(w.id).length]).toEqual(['initialized', n]);
      });
    });
  });

  describe('OK Undo (I6)', () => {
    it('deletes the ok rows within ten minutes: listed again with the same event; the others stay cleared (2-job fixture)', () => {
      const [a, b] = [dismissed('https://a.com/j/1'), dismissed('https://b.com/j/1')];
      const [ia, ib] = [{ jobId: a, eventId: newest(a).id }, { jobId: b, eventId: newest(b).id }];
      f.svc.okRejected([ia, ib]);
      f.clock.t += 600_000;
      expect(f.svc.undoOk([ia])).toEqual({ restored: 1 });
      expect(listed()).toEqual([[a, ia.eventId]]);
      expect([kinds(a), kinds(b)]).toEqual([[], ['ok']]);
    });

    it('past ten minutes is 400 and the job stays cleared', () => {
      const a = dismissed('https://a.com/j/1');
      const ia = { jobId: a, eventId: newest(a).id };
      f.svc.okRejected([ia]);
      f.clock.t += 601_000;
      bad(() => f.svc.undoOk([ia]), 'Too late to undo that.');
      expect(kinds(a)).toEqual(['ok']);
      expect(listed()).toEqual([]);
    });

    it('all or nothing: one item with no ok row (or another job\'s event) is 400 and the other ok stays (2-job fixture)', () => {
      const [a, b] = [dismissed('https://a.com/j/1'), dismissed('https://b.com/j/1')];
      const [ia, ib] = [{ jobId: a, eventId: newest(a).id }, { jobId: b, eventId: newest(b).id }];
      f.svc.okRejected([ia]);
      bad(() => f.svc.undoOk([ia, ib]), 'Too late to undo that.');
      bad(() => f.svc.undoOk([{ jobId: b, eventId: ia.eventId }]), 'Too late to undo that.');
      expect([kinds(a), kinds(b)]).toEqual([['ok'], []]);
    });

    it('only deletes ok rows: an applied or pass signal on that event id is not an OK to undo', () => {
      line(true, 5);
      const id = mk();
      f.svc.markIngested(id);
      seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(6) });
      f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' });
      bad(() => f.svc.undoOk([{ jobId: id, eventId: newest(id).id }]), 'Too late to undo that.');
      expect(kinds(id)).toEqual(['pass']);
    });
  });

  describe('move back (I3, I4, I5)', () => {
    it('without scores: Inbox, no outcome, statusChangedAt now, one done -> ingested event and one moved_back row on it', () => {
      const id = dismissed('https://a.com/j/1');
      const eventId = newest(id).id;
      f.clock.t += 5000;
      f.svc.moveBack(id, eventId);
      const ev = newest(id);
      expect(ev).toMatchObject({ fromStatus: 'done', toStatus: 'ingested', outcome: null, note: null, dismissScore: null, at: new Date(f.clock.t) });
      expect(status(id)).toMatchObject({ status: 'ingested', outcome: null, statusChangedAt: new Date(f.clock.t) });
      expect(rows(id)).toEqual([expect.objectContaining({ kind: 'moved_back', by: 'user', aiScore: 3, score: 3, statusEventId: ev.id, at: new Date(f.clock.t) })]);
      expect(f.svc.detail(id).movedBack).toBe(true);
      expect(listed()).toEqual([]);
    });

    it('a stale event id, an OK\'d job and a job moved meanwhile are 409 and write nothing', () => {
      const [a, b] = [dismissed('https://a.com/j/1'), dismissed('https://b.com/j/1')];
      conflict(() => f.svc.moveBack(a, newest(a).id + 100, { pay: 9 }), GONE);
      f.svc.okRejected([{ jobId: b, eventId: newest(b).id }]);
      conflict(() => f.svc.moveBack(b, newest(b).id), GONE);
      const eb = newest(b).id;
      f.svc.undoOk([{ jobId: b, eventId: eb }]);
      f.svc.moveBack(b, eb);
      conflict(() => f.svc.moveBack(b, eb), GONE); // already moved back
      expect(kinds(a)).toEqual([]);
      expect(status(a).status).toBe('done');
      expect(kinds(b)).toEqual(['moved_back']);
    });

    it('an unknown job is 404', () => {
      expect(() => f.svc.moveBack(999, 1)).toThrow(NotFoundException);
    });

    it('a draft lifting AI 3.0 to 9.5 moves and writes the score rows and a moved_back row with the new score', () => {
      const id = dismissed('https://a.com/j/1');
      f.svc.moveBack(id, newest(id).id, { pay: 10, level: 9 });
      expect(status(id).status).toBe('ingested');
      expect(f.svc.detail(id)).toMatchObject({ yourScores: { pay: 10, level: 9 }, score: 9.5 });
      expect(rows(id).map((r) => [r.kind, r.criterion, r.score, r.statusEventId])).toEqual([
        ['score', 'pay', 9.5, null], ['score', 'level', 9.5, null], ['moved_back', null, 9.5, newest(id).id],
      ]);
    });

    it('a draft giving 7.5 clears the line: it moves, writes its rows and leaves the list', () => {
      const id = dismissed('https://a.com/j/1');
      f.svc.moveBack(id, newest(id).id, { pay: 10, level: 5 });
      expect(status(id).status).toBe('ingested');
      expect(rows(id).map((r) => [r.kind, r.criterion, r.score])).toEqual([
        ['score', 'pay', 7.5], ['score', 'level', 7.5], ['moved_back', null, 7.5],
      ]);
      expect(listed()).toEqual([]);
    });

    it('a draft giving exactly the line (3.0 to 5.0) clears it', () => {
      const id = dismissed('https://a.com/j/1');
      f.svc.moveBack(id, newest(id).id, { pay: 5, skills: 5 });
      expect(f.svc.detail(id).score).toBe(5);
      expect(status(id).status).toBe('ingested');
    });

    it('checks against the current line: lowered meanwhile, 10 clears 4; raised meanwhile, 9.5 clears 6 (2-job fixture)', () => {
      const [a, b] = [dismissed('https://a.com/j/1'), dismissed('https://b.com/j/1')];
      line(true, 4);
      f.svc.moveBack(a, newest(a).id, { pay: 10 });
      expect(status(a).status).toBe('ingested');
      line(true, 6);
      f.svc.moveBack(b, newest(b).id, { pay: 10, skills: 9 });
      expect([status(b).status, kinds(b)]).toEqual(['ingested', ['score', 'score', 'moved_back']]);
    });
  });

  describe('move-back Undo (I6, I13)', () => {
    /** Dismissed at AI 3 under a line of 4, then saved and moved back with pay 10 (10 clears 4). */
    const moved = () => {
      const id = dismissed('https://a.com/j/1', 3, 4);
      const dismissal = newest(id);
      f.clock.t += 10_000;
      f.svc.moveBack(id, dismissal.id, { pay: 10 });
      return { id, dismissal };
    };

    it('restores Done, its outcome and time, listed with the same event; a follow-up set meanwhile stays; no moved_back row; ratings kept', () => {
      const { id, dismissal } = moved();
      f.svc.patch(id, { followUpOn: '2026-12-10', followUpReason: 'Ask Priya' });
      f.clock.t += 60_000;
      f.svc.undoMoveBack(id);
      expect(status(id)).toMatchObject({ status: 'done', outcome: 'Abandoned', statusChangedAt: dismissal.at, followUpOn: '2026-12-10', followUpReason: 'Ask Priya' });
      expect(newest(id).id).toBe(dismissal.id);
      expect(listed()).toEqual([[id, dismissal.id]]);
      expect(kinds(id)).toEqual(['score']);
      expect(f.svc.detail(id)).toMatchObject({ yourScores: { pay: 10 }, movedBack: false });
    });

    it('the Undo takes the job out of the Inbox again: onLeftInbox runs after it, not after the move back', async () => {
      const seen: number[] = [];
      f.svc.onLeftInbox((x) => seen.push(x));
      const { id } = moved();
      await new Promise((r) => setImmediate(r));
      expect(seen).toEqual([id]); // the dismissal left the Inbox; the move back entered it
      seen.length = 0;
      f.svc.undoMoveBack(id);
      await new Promise((r) => setImmediate(r));
      expect(seen).toEqual([id]);
    });

    it('at +61 s is 400 and nothing changes', () => {
      const { id } = moved();
      f.clock.t += 61_000;
      const before = [status(id), allEvents(id), rows(id)];
      bad(() => f.svc.undoMoveBack(id), 'Too late to undo that.');
      expect([status(id), allEvents(id), rows(id)]).toEqual(before);
    });

    it('after I applied is 400 and nothing changes', () => {
      const { id } = moved();
      f.svc.setStatus(id, 'applied', 'user');
      const before = [status(id), allEvents(id), rows(id)];
      bad(() => f.svc.undoMoveBack(id), 'Nothing to undo.');
      expect([status(id), allEvents(id), rows(id)]).toEqual(before);
    });

    it('an archived job is 400 and nothing changes', () => {
      const { id } = moved();
      f.svc.patch(id, { archived: true });
      const before = [status(id), allEvents(id), rows(id)];
      bad(() => f.svc.undoMoveBack(id), 'Nothing to undo.');
      expect([status(id), allEvents(id), rows(id)]).toEqual(before);
    });

    it('a done -> ingested event with no moved_back row, or whose previous event is no dismissal, is 400 (2-job fixture)', () => {
      const [a, b] = [dismissed('https://a.com/j/1'), mk('https://b.com/j/1')];
      f.handle.db.update(jobs).set({ status: 'ingested', outcome: null }).where(eq(jobs.id, a)).run();
      f.handle.db.insert(statusEvents).values({ jobId: a, fromStatus: 'done', toStatus: 'ingested', at: new Date(f.clock.t) }).run();
      bad(() => f.svc.undoMoveBack(a), 'Nothing to undo.');
      f.svc.setStatus(b, 'done', 'user', { outcome: 'Abandoned' }); // a user's Done: no dismissal
      f.handle.db.update(jobs).set({ status: 'ingested', outcome: null }).where(eq(jobs.id, b)).run();
      const ev = f.handle.db.insert(statusEvents).values({ jobId: b, fromStatus: 'done', toStatus: 'ingested', at: new Date(f.clock.t) }).returning({ id: statusEvents.id }).get();
      f.handle.db.insert(ratingEvents).values({ jobId: b, kind: 'moved_back', by: 'user', statusEventId: ev.id, at: new Date(f.clock.t) }).run();
      bad(() => f.svc.undoMoveBack(b), 'Nothing to undo.');
      expect([status(a).status, status(b).status]).toEqual(['ingested', 'ingested']);
    });

    it('a job no longer in the Inbox whose newest event is still the move back is 400', () => {
      const { id } = moved();
      f.handle.db.update(jobs).set({ status: 'applied' }).where(eq(jobs.id, id)).run();
      bad(() => f.svc.undoMoveBack(id), 'Nothing to undo.');
      expect(kinds(id)).toEqual(['score', 'moved_back']);
    });

    it('a job never moved back is 400; an unknown job is 404', () => {
      const id = dismissed('https://a.com/j/1');
      bad(() => f.svc.undoMoveBack(id), 'Nothing to undo.');
      expect(() => f.svc.undoMoveBack(999)).toThrow(NotFoundException);
    });

    it('undoing one job leaves another moved-back job alone (2-job fixture)', () => {
      const a = dismissed('https://a.com/j/1');
      const b = dismissed('https://b.com/j/1');
      f.svc.moveBack(a, newest(a).id);
      f.svc.moveBack(b, newest(b).id);
      f.svc.undoMoveBack(a);
      expect([status(a).status, status(b).status, kinds(b)]).toEqual(['done', 'ingested', ['moved_back']]);
    });
  });

  describe('onLessons (I13)', () => {
    /** Hook calls after `fn` and one turn of the event loop; none inside `fn`. */
    const fired = async (fn: () => unknown) => {
      let n = 0;
      f.svc.onLessons(() => n++);
      try {
        fn();
      } catch {
        /* a refused write: counted the same */
      }
      expect(n).toBe(0);
      await new Promise(setImmediate);
      return n;
    };

    it('fires once after a rating, OK, its Undo, a move back, its Undo, and a user move; never inside the write', async () => {
      const a = dismissed('https://a.com/j/1');
      const b = dismissed('https://b.com/j/1');
      expect(await fired(() => f.svc.setScores(a, { pay: 2 }))).toBe(1);
      const item = { jobId: a, eventId: newest(a).id };
      expect(await fired(() => f.svc.okRejected([item]))).toBe(1);
      expect(await fired(() => f.svc.undoOk([item]))).toBe(1);
      expect(await fired(() => f.svc.moveBack(b, newest(b).id))).toBe(1);
      expect(await fired(() => f.svc.undoMoveBack(b))).toBe(1);
      const c = mk('https://c.com/j/1');
      f.scoreDone(c, 8);
      expect(await fired(() => f.svc.setStatus(c, 'applied', 'user'))).toBe(1);
      expect(await fired(() => f.svc.setStatus(c, 'ingested', 'user'))).toBe(1); // the applied Undo
      expect(await fired(() => f.svc.setStatus(c, 'done', 'user', { outcome: 'Abandoned' }))).toBe(1); // a pass
    });

    it('a user move that writes or drops no signal fires nothing', async () => {
      const c = mk('https://c.com/j/1');
      f.scoreDone(c, 8);
      f.svc.setStatus(c, 'applied', 'user');
      await new Promise(setImmediate); // its own hook call, before the counting starts
      expect(await fired(() => f.svc.setStatus(c, 'interviewing', 'user'))).toBe(0);
      expect(await fired(() => f.svc.setStatus(c, 'done', 'user', { outcome: 'Rejected' }))).toBe(0);
      expect(await fired(() => f.svc.setStatus(c, 'done', 'user', { outcome: 'Abandoned' }))).toBe(0); // an outcome edit, not from the Inbox
    });

    it('a move back whose scores keep it under the line (409, rolled back) and a system move fire nothing', async () => {
      const a = dismissed('https://a.com/j/1');
      expect(await fired(() => f.svc.moveBack(a, newest(a).id, { pay: 4, skills: 5 }))).toBe(0);
      expect(await fired(() => f.scoreDone(mk('https://b.com/j/1'), 2))).toBe(0); // its auto-dismissal is a system move
    });

    it('a throwing hook is logged and the others still run', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      f.svc.onLessons(() => {
        throw new Error('hook broke');
      });
      const a = dismissed('https://a.com/j/1');
      expect(await fired(() => f.svc.setScores(a, { pay: 2 }))).toBe(1);
      expect(warn).toHaveBeenCalledWith({ event: 'lessons-hook', error: 'hook broke' });
    });
  });
});

describe('learned line and Don\'t adjust (item 5)', () => {
  const BD = { skills: 7, level: 7, location: 7, pay: 6, culture: 7 };
  let n = 0;
  const pref = (text: string) =>
    f.handle.db.insert(learnedPrefs).values({ text, origin: 'learned', createdAt: new Date(), updatedAt: new Date() }).returning().get().id;
  const del = (id: number) => f.handle.db.update(learnedPrefs).set({ state: 'deleted' }).where(eq(learnedPrefs.id, id)).run();
  /** A job with a done score run of score 7 (and `learned` when given). */
  const scored = (learned?: object, extra: object = {}) => {
    const id = mk(`https://l.com/j/${++n}`);
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { ...scoreOut(7, BD), ...extra, ...(learned && { learned }) } });
    return id;
  };
  const rate = (k: number) => Array.from({ length: k }, () => f.svc.setScores(mk(`https://r.com/j/${++n}`), historyOverall(6)));
  const line = (id: number) => f.svc.detail(id).learning;
  const listScore = (id: number) => f.svc.list().jobs.find((j) => j.id === id)!.score;

  it('I10: deleting a preference leaves the list score; the line drops its adjustment, then says it no longer applies', () => {
    rate(5);
    const [a, b, c] = [pref('pay is low'), pref('too senior'), pref('remote')];
    const adjustments = [
      { criterion: 'level', delta: -0.5, preferenceId: b, because: 'too senior' },
      { criterion: 'pay', delta: -1, preferenceId: a, because: 'pay is low' },
    ];
    const id = scored({ sent: [a, b], runId: null, adjustments });
    // The breakdown's mean as the list shows it (6.8), and the same with the nets taken back: not the AI's own 7.
    const all = { kind: 'adjusted', before: 7.1, after: 6.8, dropped: null };
    expect(line(id)).toEqual({ ...all, deletedShaped: false, items: [{ criterion: 'level', net: -0.5, because: 'too senior' }, { criterion: 'pay', net: -1, because: 'pay is low' }] });
    expect(listScore(id)).toBe(6.8); // nothing rated: the mean of the run's breakdown, (7+7+7+6+7)/5
    del(b);
    expect(listScore(id)).toBe(6.8);
    // The arrow keeps the deleted one's share (design section 4).
    expect(line(id)).toEqual({ ...all, deletedShaped: true, items: [{ criterion: 'pay', net: -1, because: 'pay is low' }] });
    del(a);
    expect(line(id)).toEqual({ kind: 'deletedOnly' });
    expect(listScore(id)).toBe(6.8);
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { ...scoreOut(6, BD), learned: { sent: [c], runId: null, adjustments: [] } } });
    expect(line(id)).toEqual({ kind: 'nothing', deletedGone: 'level' });
    expect(listScore(id)).toBe(6.8); // the re-seed keeps BD, so the mean is unchanged
  });

  it('WB5: the line ends at the score the job shows, with your weights and your own scores', () => {
    rate(5);
    const a = pref('pay is low');
    const id = scored({ sent: [a], runId: null, adjustments: [{ criterion: 'pay', delta: -1, preferenceId: a, because: 'low' }] });
    f.handle.db.update(profile).set({ scoreWeights: JSON.stringify({ skills: 1, level: 1, location: 1, pay: 5, bonus_equity: 1, culture: 1 }) }).run();
    f.svc.setScores(id, { level: 10 }); // not skills: with your own Skills the line names no numbers
    const l = line(id) as { after: number; before: number };
    expect(l.after).toBe(listScore(id));
    expect(l).toMatchObject({ before: 7.3, after: 6.8 }); // (7+10+7+7*5+7)/9 and (7+10+7+6*5+7)/9
  });

  it('a preference not deleted in an older adjusted run says nothing about it', () => {
    rate(5);
    const a = pref('pay is low');
    const id = scored({ sent: [a], runId: null, adjustments: [{ criterion: 'pay', delta: -1, preferenceId: a, because: 'low' }] });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { ...scoreOut(6, BD), learned: { sent: [a], runId: null, adjustments: [] } } });
    expect(line(id)).toEqual({ kind: 'nothing', deletedGone: null });
  });

  it('the note follows only the score run right after the adjusted one, never the newest itself or a later re-score', () => {
    rate(5);
    const [a, b] = [pref('pay is low'), pref('pay is fine')];
    const even = [
      { criterion: 'pay', delta: -1, preferenceId: a, because: 'low' },
      { criterion: 'pay', delta: 1, preferenceId: b, because: 'fine' },
    ];
    // Adjustments that net to nothing: case (3); its own deleted one is not a previous run's.
    const id = scored({ sent: [a, b], runId: null, adjustments: even });
    del(a);
    expect(line(id)).toEqual({ kind: 'nothing', deletedGone: null });
    // An adjusted run, then a re-score with none: it says so once; the next re-score (and an output-less run between) says nothing more.
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { ...scoreOut(7, BD), learned: { sent: [a], runId: null, adjustments: [even[0]] } } });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(7, BD) });
    expect(line(id)).toEqual({ kind: 'scoredBefore', deletedGone: 'pay' });
    seedRun(f, { jobId: id, kind: 'score', state: 'done' });
    expect(line(id)).toEqual({ kind: 'scoredBefore', deletedGone: 'pay' });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(7, BD) });
    expect(line(id)).toEqual({ kind: 'scoredBefore', deletedGone: null });
  });

  it('each case with no adjustment is reachable through detail()', () => {
    const b = pref('remote');
    const id = scored();
    rate(4);
    // A signal-only lesson is not a rated job.
    f.handle.db.insert(ratingEvents).values({ jobId: id, kind: 'ok', by: 'user', at: new Date(f.clock.t) }).run();
    expect(line(id)).toEqual({ kind: 'below', rated: 4, deletedGone: null });
    rate(1);
    expect(line(id)).toEqual({ kind: 'scoredBefore', deletedGone: null });
    f.handle.db.update(profile).set({ useLearned: false }).run();
    expect(line(id)).toEqual({ kind: 'off', deletedGone: null });
    f.handle.db.update(profile).set({ useLearned: true }).run();
    del(b);
    expect(line(id)).toEqual({ kind: 'noPrefs', deletedGone: null });
  });

  it('no line for a job with no real score', () => {
    const none = mk('https://l.com/none');
    expect(line(none)).toBeNull();
    const unread = mk('https://l.com/bad');
    seedRun(f, { jobId: unread, kind: 'score', state: 'done' }); // done with no output: not a real score
    expect(line(unread)).toBeNull();
  });

  it('carries the agreement drop: the last 10 far off after 10 that matched', () => {
    const a = pref('pay is low');
    for (let i = 0; i < 20; i++) {
      const j = mk(`https://d.com/j/${i}`);
      seedRun(f, { jobId: j, kind: 'score', state: 'done', output: scoreOut(3) });
      f.clock.t += 1000;
      f.svc.setScores(j, historyOverall(i < 10 ? 3 : 9));
    }
    const id = scored({ sent: [a], runId: null, adjustments: [{ criterion: 'pay', delta: -1, preferenceId: a, because: 'low' }] });
    expect(line(id)).toMatchObject({ kind: 'adjusted', dropped: { within: 0, of: 10, wasWithin: 10, wasOf: 10 } });
  });

  it("setAdjust(false) sets the flag and asks for a score; the line follows the score run's state", () => {
    rate(5);
    const a = pref('pay is low');
    const id = scored({ sent: [a], runId: null, adjustments: [] });
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: {} });
    seedRun(f, { jobId: id, kind: 'research', state: 'done', output: {} });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { ...scoreOut(7, BD), learned: { sent: [a], runId: null, adjustments: [] } } });
    f.calls.length = 0;
    f.svc.setAdjust(id, false);
    expect(status(id).noAdjust).toBe(true);
    expect(f.calls).toEqual([{ jobId: id, kind: 'score', roundId: undefined }]);
    expect(line(id)).toEqual({ kind: 'noAdjust', state: 'rescore' });
    seedRun(f, { jobId: id, kind: 'score', state: 'queued' });
    expect(line(id)).toEqual({ kind: 'noAdjust', state: 'live' });
    f.handle.db.update(runs).set({ state: 'failed' }).where(eq(runs.state, 'queued')).run();
    expect(line(id)).toEqual({ kind: 'noAdjust', state: 'rescore' });
    // A read is not a re-score on its way; a running research is (it ends in a score run).
    seedRun(f, { jobId: id, kind: 'read', state: 'running' });
    expect(line(id)).toEqual({ kind: 'noAdjust', state: 'rescore' });
    f.handle.db.update(runs).set({ state: 'failed' }).where(eq(runs.state, 'running')).run();
    seedRun(f, { jobId: id, kind: 'research', state: 'running' });
    expect(line(id)).toEqual({ kind: 'noAdjust', state: 'live' });
    f.handle.db.update(runs).set({ state: 'done' }).where(eq(runs.state, 'running')).run();
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(5, BD) });
    expect(line(id)).toEqual({ kind: 'noAdjust', state: 'done' });
    f.svc.setAdjust(id, true);
    expect(status(id).noAdjust).toBe(false);
    expect(f.calls.map((c) => c.kind)).toEqual(['score', 'score']);
    expect(line(id)).toEqual({ kind: 'scoredBefore', deletedGone: null });
  });

  // A running score read the learned inputs when it started (the handler notes them): a request after they changed replaces it.
  describe('a running score whose learned inputs changed', () => {
    const running = () => {
      rate(5);
      const p = pref('likes remote');
      const id = mk(`https://s.com/j/${++n}`);
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: 'Eng', postedBy: [], employer: null } });
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { client: null, facts: [] } });
      seedRun(f, { jobId: id, kind: 'score', state: 'running', profileVersion: f.handle.db.select().from(profile).get()!.version });
      const run = f.handle.db.select().from(runs).all().at(-1)!;
      noteScoreInputs(f.handle, run.id, scorePrefs(f.handle, id));
      f.calls.length = 0;
      return { id, p };
    };
    const ask = (id: number) => { f.svc.run(id, 'score'); return f.calls.map((c) => c.kind); };
    it.each([
      ['a preference deleted', (p: number) => del(p), ['score']],
      ['a preference edited', (p: number) => f.handle.db.update(learnedPrefs).set({ text: 'likes hybrid' }).where(eq(learnedPrefs.id, p)).run(), ['score']],
      ['a preference added', () => pref('base over equity'), ['score']],
      ['Use these when scoring off', () => f.handle.db.update(profile).set({ useLearned: false }).run(), ['score']],
      ['nothing changed', () => undefined, []],
    ] as const)('%s, then Re-score', (_n, change, want) => {
      const { id, p } = running();
      change(p);
      expect(ask(id)).toEqual(want);
    });
    it('a running score the handler has not noted yet: nothing (it reads the inputs as they are now)', () => {
      const { id, p } = running();
      forgetScoreInputs(f.handle, f.handle.db.select().from(runs).all().at(-1)!.id);
      del(p);
      expect(ask(id)).toEqual([]);
    });
  });

  it.each(['queued', 'running'] as const)('setAdjust while a score is %s asks for a new one: the flag changed what it scores with', (state) => {
    const id = mk();
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: 'Eng', postedBy: [], employer: null } });
    seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { client: null, facts: [] } });
    seedRun(f, { jobId: id, kind: 'score', state, profileVersion: f.handle.db.select().from(profile).get()!.version });
    f.calls.length = 0;
    f.svc.setAdjust(id, false);
    expect(f.calls.map((c) => c.kind)).toEqual(['score']);
  });

  it("setAdjust on a hand job while its chain's screen runs asks for a score, not a second chain", () => {
    const r = f.svc.createManual({ company: 'Linear', title: 'Eng', location: '', salary: '' });
    const id = 'created' in r ? r.created.id : expect.unreachable('no job was created');
    seedRun(f, { jobId: id, kind: 'screen', state: 'running', profileVersion: f.handle.db.select().from(profile).get()!.version });
    f.calls.length = 0;
    f.svc.setAdjust(id, false);
    expect(f.calls.map((c) => c.kind)).toEqual(['score']);
  });

  it('setAdjust keeps the score path: no research since the read asks for the chain, and the line reads live while it runs', () => {
    const id = mk('https://l.com/chain');
    f.handle.db.update(jobs).set({ byHand: true }).where(eq(jobs.id, id)).run(); // the chain is a hand job's
    // A score that sent preferences: until a new one lands, the line is live or rescore.
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { ...scoreOut(7, BD), learned: { sent: [pref('p')], runId: null, adjustments: [] } } });
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: {} });
    f.calls.length = 0;
    f.svc.setAdjust(id, false);
    expect(f.calls.map((c) => c.kind)).toEqual(['screen']);
    seedRun(f, { jobId: id, kind: 'screen', state: 'queued' }); // what the queue writes for that enqueue
    expect(line(id)).toEqual({ kind: 'noAdjust', state: 'live' });
  });

  it('a stored learned without sent or adjustments reads as absent, never throws', () => {
    rate(5);
    const a = pref('pay is low');
    const id = scored({ runId: null, adjustments: [{ criterion: 'pay', delta: -1, preferenceId: a, because: 'low' }] }); // no sent
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { ...scoreOut(7, BD), learned: { sent: [a], runId: null } } }); // no adjustments
    expect(line(id)).toEqual({ kind: 'scoredBefore', deletedGone: null });
    del(a);
    expect(line(id)).toEqual({ kind: 'noPrefs', deletedGone: null });
  });

  it('P1: the line reads only what its kind needs, each table at most once', () => {
    rate(5);
    const a = pref('pay is low');
    // Two items: the deleted set is asked twice, and read once.
    const adj = [{ criterion: 'pay', delta: -1, preferenceId: a, because: 'low' }, { criterion: 'level', delta: -1, preferenceId: a, because: 'senior' }];
    // Each rated job's cell points at its own score run: storedPairs reads them all, in one statement.
    for (const r of f.handle.db.select().from(ratingEvents).all()) {
      seedRun(f, { jobId: r.jobId, kind: 'score', state: 'done', output: scoreOut(6) });
      const s = f.handle.db.select({ id: runs.id }).from(runs).all().at(-1)!;
      f.handle.db.update(ratingEvents).set({ scoreRunId: s.id }).where(eq(ratingEvents.id, r.id)).run();
    }
    const kinds = {
      adjusted: scored({ sent: [a], runId: null, adjustments: adj }),
      nothing: scored({ sent: [a], runId: null, adjustments: [] }),
      scoredBefore: scored(),
      noAdjust: scored({ sent: [a], runId: null, adjustments: adj }),
    };
    f.handle.db.update(jobs).set({ noAdjust: true }).where(eq(jobs.id, kinds.noAdjust)).run();
    const prepare = vi.spyOn(f.handle.sqlite, 'prepare');
    const reads = (id: number) => {
      prepare.mockClear();
      const kind = line(id)?.kind;
      const sql = prepare.mock.calls.map(([q]) => q);
      const n = (re: RegExp) => sql.filter((q) => re.test(q)).length;
      // Every rating row (no job filter), the learning tables, and one score run by id (storedPairs).
      return { kind, allRatings: n(/from "rating_events"(?! where)/), prefs: n(/from "learned_prefs"/), learnRuns: n(/from "learn_runs"/), runById: n(/from "runs" where "runs"."id" (=|in)/) };
    };
    expect(reads(kinds.noAdjust)).toEqual({ kind: 'noAdjust', allRatings: 0, prefs: 0, learnRuns: 0, runById: 0 });
    expect(reads(kinds.nothing)).toEqual({ kind: 'nothing', allRatings: 0, prefs: 0, learnRuns: 0, runById: 0 });
    expect(reads(kinds.scoredBefore)).toEqual({ kind: 'scoredBefore', allRatings: 1, prefs: 1, learnRuns: 0, runById: 0 });
    expect(reads(kinds.adjusted)).toEqual({ kind: 'adjusted', allRatings: 1, prefs: 1, learnRuns: 1, runById: 1 });
    prepare.mockRestore();
  });

  it('setAdjust: 404 on a missing job; a failed enqueue leaves the flag unset', () => {
    expect(() => f.svc.setAdjust(999, false)).toThrow(NotFoundException);
    const id = mk('https://l.com/fail');
    f.enq.enqueue = () => {
      throw new Error('queue down');
    };
    expect(() => f.svc.setAdjust(id, false)).toThrow('queue down');
    expect(status(id).noAdjust).toBe(false);
  });
});

describe('apply runs on the job (I9, I18)', () => {
  const inbox = () => {
    const id = mk(`https://a.com/j/${Math.random().toString(36).slice(2)}`);
    f.svc.markIngested(id);
    return id;
  };
  const addRun = (jobId: number, state: string, fieldsJson: string | null = null) =>
    f.handle.db.insert(applyRuns).values({ jobId, state, fieldsJson, createdAt: new Date(f.clock.t), endedAt: state === 'submitted' ? new Date(f.clock.t) : null }).returning({ id: applyRuns.id }).get().id;
  const flush = () => new Promise((r) => setImmediate(r));

  it('applying is present for a queued run (list and detail), absent once it closed', () => {
    const [a, b] = [inbox(), inbox()];
    const runId = addRun(a, 'queued');
    addRun(b, 'closed');
    const listed = f.svc.list().jobs;
    expect(listed.find((j) => j.id === a)?.applying).toEqual({ runId, state: 'queued' });
    expect(listed.find((j) => j.id === b)?.applying).toBeUndefined();
    expect(f.svc.detail(a).applying).toEqual({ runId, state: 'queued' });
    f.handle.db.update(applyRuns).set({ state: 'closed' }).where(eq(applyRuns.id, runId)).run();
    expect(f.svc.list().jobs.find((j) => j.id === a)?.applying).toBeUndefined();
  });

  it.each(['{bad json', '[1,', '[1]', '"text"', 'null'])('applyRecords is absent for a submitted run whose fields_json is %s; the job still answers', (bad) => {
    const a = inbox();
    addRun(a, 'submitted', bad);
    expect(f.svc.detail(a).applyRecords).toBeUndefined();
    expect(f.svc.detail(a).id).toBe(a);
  });

  it.each([
    ['{}', { host: '', pages: 1, fields: [], answered: 0, tookControl: 0, confirmation: null, sent: [] }],
    ['{"fields":"x"}', { host: '', pages: 1, fields: [], answered: 0, tookControl: 0, confirmation: null, sent: [] }],
    ['{"host":"h","confirmation":5}', { host: 'h', pages: 1, fields: [], answered: 0, tookControl: 0, confirmation: null, sent: [] }],
  ])('applyRecords for a wrong-shaped fields_json %s is the normalized record', (v, record) => {
    const a = inbox();
    const runId = addRun(a, 'submitted', v);
    expect(f.svc.detail(a).applyRecords).toEqual([{ runId, at: new Date(f.clock.t).toISOString(), record }]);
  });

  it('applyRecords holds every submitted run, oldest first, and the move each one made names it', () => {
    const a = inbox();
    const rec = (host: string) => JSON.stringify({ host, pages: 2, fields: [], answered: 1, tookControl: 0, confirmation: 'Thanks', sent: [], filled: true, screenshot: null });
    const older = addRun(a, 'submitted', rec('old.example'));
    f.svc.agentApplied(a, new Date(f.clock.t));
    const newer = addRun(a, 'submitted', rec('new.example'));
    addRun(a, 'closed', rec('closed.example'));
    const at = new Date(f.clock.t).toISOString(), more = { pages: 2, fields: [], answered: 1, tookControl: 0, confirmation: 'Thanks', sent: [] };
    expect(f.svc.detail(a).applyRecords).toEqual([{ runId: older, at, record: { host: 'old.example', ...more } }, { runId: newer, at, record: { host: 'new.example', ...more } }]);
    expect(f.svc.detail(a).timeline.flatMap((e) => e.run ?? [])).toHaveLength(1);
    expect(f.svc.detail(inbox()).applyRecords).toBeUndefined();
  });

  it('onLeftInbox runs after a move out of the Inbox or an archive, not for other moves', async () => {
    const seen: number[] = [];
    f.svc.onLeftInbox((id) => seen.push(id));
    const [a, b, c] = [inbox(), inbox(), inbox()];
    f.svc.setStatus(a, 'applied', 'user');
    f.svc.patch(b, { archived: true });
    f.svc.patch(b, { archived: true }); // already archived: no second call
    f.svc.setStatus(a, 'interviewing', 'user'); // not from the Inbox
    f.svc.patch(c, { notes: 'x' });
    expect(seen).toEqual([]); // never inside the request
    await flush();
    expect(seen).toEqual([a, b]);
  });
});

describe('auto-dismiss skips a job with an open apply run (fix round 1, item 3)', () => {
  const scored = (url: string, score: number) => {
    const id = mk(url);
    f.svc.markIngested(id);
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(score) });
    return id;
  };
  const openRun = (jobId: number, state: string) => f.handle.db.insert(applyRuns).values({ jobId, state, createdAt: new Date(f.clock.t) }).run();
  const on = () => f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();

  it('a fresh low score leaves a queued and a submitting job in the Inbox, their runs open; a job without one is dismissed', () => {
    on();
    const [a, b, c] = [scored('https://a.com/j/1', 3), scored('https://b.com/j/1', 3), scored('https://c.com/j/1', 3)];
    openRun(a, 'queued');
    openRun(b, 'submitting');
    for (const id of [a, b, c]) f.scoreDone(id, 2);
    expect([status(a).status, status(b).status, status(c).status]).toEqual(['ingested', 'ingested', 'done']);
    expect(f.handle.db.select().from(applyRuns).all().map((r) => r.state)).toEqual(['queued', 'submitting']);
  });

  it('the sweep skips jobs with an open run, confirm included', () => {
    on();
    const [a, b, c] = [scored('https://a.com/j/1', 2), scored('https://b.com/j/1', 2), scored('https://c.com/j/1', 2)];
    openRun(a, 'confirm');
    openRun(b, 'running');
    expect(f.svc.dismissBelowLine(5)).toEqual({ moved: 1 });
    expect([status(a).status, status(b).status, status(c).status]).toEqual(['ingested', 'ingested', 'done']);
  });

  // Task 21 fix round 2: a stopped run's job is back in the Inbox but stays protected: the user may be finishing its form by hand.
  it('a stopped run keeps its job: the sweep and a fresh low score skip it and its run stays open; a job without a run is dismissed', () => {
    on();
    const [a, b] = [scored('https://a.com/j/1', 2), scored('https://b.com/j/1', 2)];
    openRun(a, 'stopped');
    expect(f.svc.dismissBelowLine(5)).toEqual({ moved: 1 });
    expect([status(a).status, status(b).status]).toEqual(['ingested', 'done']);
    f.scoreDone(a, 1);
    expect(status(a).status).toBe('ingested');
    expect(f.handle.db.select().from(applyRuns).all().map((r) => r.state)).toEqual(['stopped']);
  });
});

describe('agentApplied: exactly one applied signal and no pass from the run (fix round 2, item 1)', () => {
  const sig = (id: number) => f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all().map((r) => r.kind).sort();
  const inbox = (url: string) => {
    const id = mk(url);
    f.svc.markIngested(id);
    return id;
  };

  it('Inbox, then Done (Abandoned) by hand, then Yes: Applied with only the applied signal', () => {
    const a = inbox('https://a.com/j/9');
    const since = new Date(f.clock.t);
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned' });
    f.svc.agentApplied(a, since);
    expect({ st: status(a).status, sig: sig(a) }).toEqual({ st: 'applied', sig: ['applied'] });
  });

  it('I applied, then Done, then Yes: Applied, still one applied signal', () => {
    const a = inbox('https://a.com/j/8');
    const since = new Date(f.clock.t);
    f.svc.setStatus(a, 'applied', 'user');
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Rejected' });
    f.svc.agentApplied(a, since);
    expect({ st: status(a).status, sig: sig(a) }).toEqual({ st: 'applied', sig: ['applied'] });
  });

  it("Undo of the agent's move to Applied keeps the applied signal; a hand-made one drops it; a hand re-mark adds no second", () => {
    const a = inbox('https://a.com/j/5');
    f.svc.agentApplied(a, new Date(f.clock.t));
    expect({ st: status(a).status, sig: sig(a) }).toEqual({ st: 'applied', sig: ['applied'] });
    f.svc.setStatus(a, 'ingested', 'user');
    expect({ st: status(a).status, sig: sig(a) }).toEqual({ st: 'ingested', sig: ['applied'] });
    f.svc.setStatus(a, 'applied', 'user');
    expect(sig(a)).toEqual(['applied']);
    const b = inbox('https://a.com/j/4');
    f.svc.setStatus(b, 'applied', 'user');
    f.svc.setStatus(b, 'ingested', 'user');
    expect({ st: status(b).status, sig: sig(b) }).toEqual({ st: 'ingested', sig: [] });
  });

  it('from the Inbox: one applied signal; a pass from before the run stays; past Applied the status stays', () => {
    const a = inbox('https://a.com/j/7');
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned' });
    f.handle.db.update(jobs).set({ status: 'ingested' }).where(eq(jobs.id, a)).run(); // back in the Inbox (as a move back leaves it)
    f.clock.t += 1000;
    f.svc.agentApplied(a, new Date(f.clock.t));
    expect({ st: status(a).status, sig: sig(a) }).toEqual({ st: 'applied', sig: ['applied', 'pass'] });
    const b = inbox('https://a.com/j/6');
    f.svc.setStatus(b, 'interviewing', 'user');
    f.svc.agentApplied(b, new Date(f.clock.t));
    f.svc.agentApplied(b, new Date(f.clock.t));
    expect({ st: status(b).status, sig: sig(b) }).toEqual({ st: 'interviewing', sig: ['applied'] });
  });
});

describe('summariesOf', () => {
  it('32,768 ids (32,767 unique after the dedupe) are read in chunks, never past SQLite\'s bind limit; jobs in the second and last chunk are returned', () => {
    const [a, b, c, d] = [mk('https://a.com/j/1'), mk('https://a.com/j/2'), mk('https://a.com/j/3'), mk('https://a.com/j/4')];
    const ids = Array.from({ length: 32_768 }, (_, i) => 1_000_000 + i); // nonexistent jobs fill the binds; one repeat of a leaves 32,767 unique
    [ids[0], ids[4999], ids[5000], ids[32_766], ids[32_767]] = [a, d, b, a, c]; // first chunk, a chunk's last slot, second chunk, a repeat of a in the last chunk, last chunk
    expect(f.svc.summariesOf(ids).map((j) => j.id).sort((x, y) => x - y)).toEqual([a, b, c, d]); // each once
  });
});

describe('hasChat', () => {
  const chat = (jobId: number) => f.handle.db.insert(chatMessages).values({ jobId, role: 'user', text: 'hi', createdAt: new Date(f.clock.t) }).run();
  it('is false before a chat row and true after, in list, summariesOf and detail; only for that job', () => {
    const [a, b] = [mk('https://a.com/j/1'), mk('https://a.com/j/2')];
    const flags = () => [f.svc.list().jobs.map((j) => [j.id, j.hasChat]).sort(), f.svc.summariesOf([a, b]).map((j) => [j.id, j.hasChat]).sort(), [[a, f.svc.detail(a).hasChat], [b, f.svc.detail(b).hasChat]]];
    expect(flags()).toEqual([[[a, false], [b, false]], [[a, false], [b, false]], [[a, false], [b, false]]]);
    chat(a);
    chat(a);
    expect(flags()).toEqual([[[a, true], [b, false]], [[a, true], [b, false]], [[a, true], [b, false]]]);
  });
});

/** Invariant 9: every score read and write resolves the user's weights once per operation, and a corrupt stored column
 * gets one `score-weights-fallback` warn from the boundary that resolved — never one per job (list() is 249 jobs in
 * production, okRejected is bounded only by LISTED_MAX = 10_000). */
describe('score weights (invariant 9)', () => {
  const read = { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] };
  /** Six criteria with values: the plain mean is 5, and skills counted three times is 6.3 (50/8) — Task 3's composition
   * fixture, read end to end here. */
  const six = { skills: 10, level: 0, location: 5, pay: 5, bonus_equity: 5, culture: 5 };
  /** Five criteria with values (no bonus_equity): the plain mean is 4.2, and pay counted once with nothing else is 1.0. */
  const five = { skills: 5, level: 5, location: 5, pay: 1, culture: 5 };
  const HEAVY = { ...DEFAULT_WEIGHTS, skills: 3 };
  const PAY_ONLY = { ...DEFAULT_WEIGHTS, skills: 0, level: 0, location: 0, bonus_equity: 0, culture: 0 };
  const stored = (w: string | null) => f.handle.db.update(profile).set({ scoreWeights: w }).run();
  const rowsOf = (id: number) => f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all();
  const signalOf = (id: number, kind: string) => rowsOf(id).find((r) => r.kind === kind);
  const eventIdOf = (id: number) => allEvents(id).at(-1)?.id ?? expect.unreachable('the job has no status event');
  /** A job with a done read and a done score run carrying `bd`; no ratings of its own. */
  const scored = (bd: Record<string, number> = six, url = 'https://a.com/j/1') => {
    const id = mk(url);
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: read });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(5, bd) });
    return id;
  };
  /** The `score-weights-fallback` warns `fn` emitted, and how many profile rows it read. */
  const resolving = (fn: () => unknown) => {
    const warns: Record<string, unknown>[] = [];
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void warns.push(m as Record<string, unknown>));
    let reads = 0;
    const prep = f.handle.sqlite.prepare.bind(f.handle.sqlite);
    const spy = vi.spyOn(f.handle.sqlite, 'prepare').mockImplementation(((sql: string) => {
      if (/^select .* from "profile"/.test(sql)) reads++;
      return prep(sql);
    }) as typeof f.handle.sqlite.prepare);
    try {
      fn();
    } finally {
      warn.mockRestore();
      spy.mockRestore();
    }
    return { warns: warns.filter((w) => w.event === 'score-weights-fallback'), reads };
  };

  it('a weights change moves a real job\'s displayed score in list, summariesOf and detail', () => {
    const id = scored();
    const shown = () => [f.svc.list().jobs[0].score, f.svc.summariesOf([id])[0].score, f.svc.detail(id).score];
    expect(shown()).toEqual([5, 5, 5]); // the NULL column: every criterion weighs 1
    stored(JSON.stringify(HEAVY));
    expect(shown()).toEqual([6.3, 6.3, 6.3]); // skills counted three times: 50/8
  });

  // Invariant 10's server half: the detail response carries the weights the browser's overall box must average with, so the
  // box and the tile cannot drift apart. The corrupt arm is the reader's own rule, read across the HTTP boundary.
  it('detail sends the weights it scored the job with, and the set a corrupt column fell back to', () => {
    const id = scored();
    expect(f.svc.detail(id).scoreWeights).toEqual(DEFAULT_WEIGHTS); // the NULL column: no weights stored, not corruption
    stored(JSON.stringify(HEAVY));
    expect(f.svc.detail(id).scoreWeights).toEqual(HEAVY);
    stored('{"skills": 3, "level": 99}'); // one weight in range, one out of it: the in-range one is kept, the other falls back
    expect(f.svc.detail(id).scoreWeights).toEqual({ ...DEFAULT_WEIGHTS, skills: 3 });
  });

  it('the score a rating stores is the weighted one, the number the activity feed reads back', () => {
    const id = scored();
    expect(f.svc.setScores(id, { pay: 5 }).score).toBe(5);
    stored(JSON.stringify(HEAVY));
    expect(f.svc.setScores(id, { culture: 5 })).toEqual({ score: 6.3 });
    expect(rowsOf(id).at(-1)).toMatchObject({ criterion: 'culture', score: 6.3 });
  });

  it('the score-done hook dismisses under the user\'s weights, and the moved_back row carries them with no scores sent', () => {
    line(true, 2);
    const id = scored(five);
    stored(JSON.stringify(PAY_ONLY));
    f.scoreDone(id, 5); // the run's own score is 5; the hook reads the weighted 1.0
    expect(status(id).status).toBe('done'); // 1.0 is under the line of 2; the plain 4.2 would not dismiss
    f.svc.moveBack(id, eventIdOf(id)); // the no-scores path Rejected.tsx takes
    expect(signalOf(id, 'moved_back')).toMatchObject({ score: 1 });
  });

  it('a Pass from the Inbox, and the agent\'s applied signal, both store the weighted score', () => {
    const pass = scored(five, 'https://a.com/p/1');
    const agent = scored(five, 'https://a.com/a/1');
    stored(JSON.stringify(PAY_ONLY));
    f.svc.markIngested(pass);
    f.svc.setStatus(pass, 'done', 'user', { outcome: 'Abandoned' });
    f.svc.agentApplied(agent, new Date(0)); // still initialized: the signal branch, not the move
    expect([signalOf(pass, 'pass'), signalOf(agent, 'applied')].map((r) => r?.score)).toEqual([1, 1]);
  });

  it('the line sweep dismisses under the user\'s weights, over the whole board', () => {
    line(true, 3);
    const ids = [1, 2, 3].map((i) => scored(five, `https://a.com/s/${i}`));
    expect(f.svc.dismissBelowLine(3)).toEqual({ moved: 0 }); // the plain 4.2 clears the line of 3
    stored(JSON.stringify(PAY_ONLY));
    let moved = -1;
    const { warns } = resolving(() => { moved = f.svc.dismissBelowLine(3).moved; });
    expect(moved).toBe(3); // the weighted 1.0 is under the line
    expect(warns).toEqual([]); // a valid column never warns
    expect(ids.map((id) => status(id).status)).toEqual(['done', 'done', 'done']);
  });

  it('the sweep over 3 jobs resolves once, and its 3 system dismissals resolve nothing (the second non-list arm)', () => {
    line(true, 6);
    const ids = [1, 2, 3].map((i) => scored(five, `https://a.com/w/${i}`));
    stored('not json{');
    let moved = -1;
    const { warns, reads } = resolving(() => { moved = f.svc.dismissBelowLine(6).moved; });
    expect(moved).toBe(3); // the fallback all-1 mean 4.2 is under the line of 6
    expect(warns).toEqual([{ event: 'score-weights-fallback', cause: 'unparseable', keys: [] }]);
    expect(reads).toBe(1); // one profile read for the sweep: `dismiss` goes through setStatus with by 'system', which writes no signal
    expect(ids.map((id) => status(id).status)).toEqual(['done', 'done', 'done']);
  });

  it('a hand-typed job that duplicates a stored one shows the weighted score in its duplicate summary', () => {
    scored(six, 'https://a.com/j/1');
    stored(JSON.stringify(HEAVY));
    const r = f.svc.createManual({ company: 'Acme', title: 'Eng', url: 'https://a.com/j/1' });
    expect(r).toMatchObject({ sameLink: true, duplicate: { score: 6.3 } });
  });

  it('list() over 4 jobs with a corrupt column warns once, and reads the profile row once', () => {
    const ids = [1, 2, 3, 4].map((i) => scored(six, `https://a.com/j/${i}`));
    stored('not json{');
    const { warns, reads } = resolving(() => f.svc.list());
    expect(ids).toHaveLength(4);
    expect(warns).toEqual([{ event: 'score-weights-fallback', cause: 'unparseable', keys: [] }]);
    expect(reads).toBe(1);
  });

  it('okRejected over 3 items warns once, not once per item (the non-list arm)', () => {
    line(true, 6);
    const ids = [1, 2, 3].map((i) => {
      const id = scored(five, `https://a.com/r/${i}`);
      f.scoreDone(id, 5); // the plain 4.2 is under the line of 6: all three are listed
      return id;
    });
    expect(ids.map(status).map((j) => j.status)).toEqual(['done', 'done', 'done']);
    stored('not json{');
    const items = ids.map((id) => ({ jobId: id, eventId: eventIdOf(id) }));
    let cleared = -1;
    const { warns, reads } = resolving(() => { cleared = f.svc.okRejected(items).cleared; });
    expect(cleared).toBe(3);
    expect(warns).toEqual([{ event: 'score-weights-fallback', cause: 'unparseable', keys: [] }]);
    expect(reads).toBe(1);
  });

  it('a column that parses but is not a plain object warns cause non-object: an array, a scalar and null', () => {
    const id = scored();
    for (const raw of ['[1,2,3]', '3', 'null', 'true', '"pay"']) {
      stored(raw);
      expect(resolving(() => f.svc.detail(id)).warns, raw).toEqual([{ event: 'score-weights-fallback', cause: 'non-object', keys: [] }]);
    }
  });

  it('a present out-of-range key warns cause key-rejected naming it, and the keys it did not name are kept', () => {
    const id = scored();
    stored(JSON.stringify({ skills: 2, pay: 99 })); // pay is out of range; skills: 2 survives the reset
    expect(resolving(() => f.svc.detail(id)).warns).toEqual([{ event: 'score-weights-fallback', cause: 'key-rejected', keys: ['pay'] }]);
    expect(f.svc.detail(id).score).toBe(5.7); // skills twice, the rest once: 40/7 — all-1 would read 5
  });

  it('a present wrong-typed key warns cause key-rejected naming it', () => {
    const id = scored();
    stored(JSON.stringify({ skills: 'two', pay: 99 }));
    // keys follow BREAKDOWN_KEYS order (skills before pay), so the log names both and their order is the schema's.
    expect(resolving(() => f.svc.detail(id)).warns).toEqual([{ event: 'score-weights-fallback', cause: 'key-rejected', keys: ['skills', 'pay'] }]);
  });

  it('a key merely missing is growth, not corruption: it never warns', () => {
    const id = scored();
    stored(JSON.stringify({ skills: 2 })); // five of the six keys absent, as a seventh criterion would leave them
    expect(resolving(() => f.svc.detail(id)).warns).toEqual([]);
    expect(f.svc.detail(id).score).toBe(5.7);
  });

  it('the NULL column is "no weights", not corruption: it never warns (every install after 0027)', () => {
    const id = scored();
    stored(null);
    expect(resolving(() => f.svc.detail(id)).warns).toEqual([]);
    expect(f.svc.detail(id).score).toBe(5);
  });
});

describe('historyOf (JobRef.history)', () => {
  const at = (n: number) => new Date(Date.UTC(2026, 0, n));
  const job = (o: object) => ({ status: 'ingested', outcome: null, archivedAt: null, statusChangedAt: at(20), ...o }) as Parameters<typeof historyOf>[0];
  const ev = (toStatus: string, outcome: string | null, n: number) => ({ toStatus, outcome, at: at(n), closedJson: null }) as Parameters<typeof historyOf>[1][number];
  const shape = (h: ReturnType<typeof historyOf>) => h.map((x) => [x.kind, x.outcome, x.at.slice(8, 10)]);

  it('lists applied, each move to Done, the archive and the Inbox entry oldest first, whatever order they were found in', () => {
    const h = historyOf(job({ status: 'done', outcome: 'Accepted', archivedAt: at(9) }), [ev('done', 'Abandoned', 3), ev('done', 'Rejected', 7)], { at: at(5), pending: false });
    expect(shape(h)).toEqual([['done', 'Abandoned', '03'], ['applied', undefined, '05'], ['done', 'Accepted', '07'], ['archived', undefined, '09']]);
  });
  it('an Inbox job shows "inbox" at its last status change; an archived Inbox job shows only the archive', () => {
    expect(shape(historyOf(job({}), [], null))).toEqual([['inbox', undefined, '20']]);
    expect(shape(historyOf(job({ archivedAt: at(21) }), [], null))).toEqual([['archived', undefined, '21']]);
  });
  it('only the newest Done takes the job\'s current outcome, and only while the job is Done', () => {
    const evs = [ev('done', 'Rejected', 3), ev('done', 'Abandoned', 7)];
    expect(shape(historyOf(job({ status: 'done', outcome: 'Accepted' }), evs, null))).toEqual([['done', 'Rejected', '03'], ['done', 'Accepted', '07']]);
    expect(shape(historyOf(job({ status: 'applied' }), evs, null))).toEqual([['done', 'Rejected', '03'], ['done', 'Abandoned', '07']]);
  });
  it('a move the AI made as a copy (dupRun) is marked byAi; any other move to Done is not', () => {
    const mv = { ...ev('done', 'Abandoned', 3), dupRun: 9 } as Parameters<typeof historyOf>[1][number];
    const plain = { ...ev('done', 'Abandoned', 5), dupRun: null } as Parameters<typeof historyOf>[1][number];
    const h = historyOf(job({ status: 'done', outcome: 'Abandoned' }), [mv, plain], null);
    expect(h.map((x) => x.byAi)).toEqual([true, undefined]);
  });
  it('a move for a known post is also marked byPost, read from the run that made it; an AI move and one with no such run are not', () => {
    const run = (id: number, o: object) => ({ id, outputJson: JSON.stringify({ copyOf: 1, checked: [1], failed: false, ...o }) }) as RunRow;
    const mv = (n: number, dupRun: number) => ({ ...ev('done', 'Abandoned', n), dupRun }) as Parameters<typeof historyOf>[1][number];
    const h = historyOf(job({ status: 'done', outcome: 'Abandoned' }), [mv(3, 8), mv(4, 9), mv(5, 10)], null, [run(8, { knownPost: { urlKey: 'k' } }), run(9, {})]);
    expect(h.map((x) => [x.byAi, x.byPost])).toEqual([[true, true], [true, undefined], [true, undefined]]);
  });
  it('each move to Done says how it ended; one the app made says nothing', () => {
    const user = (n: number, o: object = {}) => ({ ...ev('done', 'Abandoned', n), dupRun: null, dismissScore: null, ending: null, fromStatus: 'applied', note: null, ...o }) as Parameters<typeof historyOf>[1][number];
    const evs = [user(1), user(2, { ending: 'noReply' }), user(3, { ending: 'withdrew' }), user(4, { fromStatus: 'initialized', note: 'duplicate' }), user(5, { dismissScore: 3 }), user(6, { dupRun: 9 }), user(7, { outcome: 'Rejected' }), user(8, { note: 'duplicate' })];
    const h = historyOf(job({ status: 'applied' }), evs, null);
    expect(h.map((x) => [x.ended, x.sameCopy])).toEqual([['passed', undefined], ['noReply', undefined], ['withdrew', undefined], ['passed', true], [undefined, undefined], [undefined, undefined], ['rejected', undefined], ['passed', undefined]]);
  });
  it('no signals, no entries; a non-Done event is no entry', () => {
    expect(historyOf(job({ status: 'applied' }), [ev('applied', null, 2)], null)).toEqual([]);
  });
});

describe('copies of applied jobs (similarApplied, companyJobs)', () => {
  const sum = (id: number) => f.svc.list().jobs.find((j) => j.id === id)!;
  const add = (company: string, title: string) => {
    const id = f.svc.create([`https://x.com/${Math.random().toString(36).slice(2)}`], false).created[0].id;
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: company, positionTitle: title, location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null } });
    return id;
  };
  const apply = (id: number) => { f.svc.markIngested(id); f.svc.setStatus(id, 'applied', 'user'); };
  it('the summary carries the company key History groups by: spellings share it, a typed client keys, a client not named has none', () => {
    const [a, b, c] = [add('Acme', 'Staff Eng'), add('ACME, Inc.', 'Data Eng'), add('Confidential', 'Eng')];
    expect([sum(a).companyKey, sum(b).companyKey]).toEqual([companyKey('Acme'), companyKey('Acme')]);
    expect('companyKey' in sum(c)).toBe(false);
    f.handle.db.update(jobs).set({ clientOverride: 'Acme' }).where(eq(jobs.id, c)).run();
    expect(sum(c).companyKey).toBe(companyKey('Acme'));
  });

  it('B dismissed against A, B applied, C (same role) is blocked by B', () => {
    const [A, B] = [add('Acme', 'Staff Eng'), add('Acme', 'Staff Eng')];
    f.handle.db.update(jobs).set({ duplicateOf: A }).where(eq(jobs.id, B)).run();
    f.svc.notDuplicate(B);
    f.svc.setStatus(A, 'done', 'system', { outcome: 'Abandoned' });
    apply(B);
    const C = add('Acme', 'Staff Eng');
    expect(sum(C)).toMatchObject({ copyBlock: true, blockedBy: { id: B } });
    expect(sum(A).copyBlock).toBe(false); // A and B are a dismissed pair
  });

  it('the reverse edge: D, judged a copy of C, is applied, so C is blocked', () => {
    const [C, D] = [add('Acme', 'Staff Eng'), add('Acme', 'Platform Eng')];
    f.svc.markIngested(C);
    f.handle.db.update(jobs).set({ duplicateOf: C }).where(eq(jobs.id, D)).run();
    apply(D);
    expect(sum(C)).toMatchObject({ copyBlock: true, blockedBy: { id: D } });
  });

  it('a job applied with only a run at confirm blocks too (pending); Apply anyway clears copyBlock but keeps blockedBy', () => {
    const [A, B] = [add('Acme', 'Staff Eng'), add('Acme', 'Staff Eng')];
    f.handle.db.insert(applyRuns).values({ jobId: A, state: 'confirm', createdAt: new Date() }).run();
    expect(f.svc.applyBlock(B)).toEqual({ other: A, pending: true });
    f.handle.db.update(jobs).set({ applyAgainAt: new Date() }).where(eq(jobs.id, B)).run();
    expect(sum(B)).toMatchObject({ copyBlock: false, applyAgain: true, blockedBy: { id: A } });
    expect(f.svc.applyBlock(B)).toBeNull();
  });

  it('apply-again on clears copyBlock and carries the stopped copy on once; off blocks again and cancels the queued step', () => {
    const [A, B] = [add('Acme', 'Staff Eng'), add('Acme', 'Staff Eng')];
    apply(A);
    f.handle.db.update(jobs).set({ duplicateOf: A }).where(eq(jobs.id, B)).run();
    expect(sum(B).copyBlock).toBe(true);
    f.calls.length = 0;
    f.svc.applyAgain(B, true);
    f.svc.applyAgain(B, true);
    expect(sum(B).copyBlock).toBe(false);
    expect(f.calls).toEqual([{ jobId: B, kind: 'screen' }]);
    seedRun(f, { jobId: B, kind: 'screen', state: 'queued' });
    f.svc.applyAgain(B, false);
    expect(sum(B).copyBlock).toBe(true);
    expect(f.handle.db.select().from(runs).where(and(eq(runs.jobId, B), eq(runs.kind, 'screen'))).get()?.state).toBe('superseded');
  });

  it('Not the same job on a job blocked only through blockedBy remembers the pair and queues nothing', () => {
    const [A, B] = [add('Acme', 'Staff Eng'), add('Acme', 'Staff Eng')];
    apply(A);
    f.svc.markIngested(B);
    f.calls.length = 0;
    f.svc.notDuplicate(B);
    expect([sum(B).copyBlock, f.calls]).toEqual([false, []]);
  });

  it('resumeStep: the first undone step since the newest read; null when all done or no read', () => {
    const rs = (...k: [string, string][]) => k.map(([kind, state], i) => ({ id: i + 1, kind, state, intent: null, outputJson: null }) as unknown as RunRow);
    expect(resumeStep(rs(['read', 'done']))).toBe('screen');
    expect(resumeStep(rs(['read', 'done'], ['match', 'done']))).toBe('screen');
    expect(resumeStep(rs(['read', 'done'], ['match', 'done'], ['screen', 'done']))).toBe('research');
    expect(resumeStep(rs(['read', 'done'], ['match', 'done'], ['screen', 'done'], ['research', 'done']))).toBe('score');
    expect(resumeStep(rs(['read', 'done'], ['match', 'done'], ['screen', 'done'], ['research', 'done'], ['score', 'done']))).toBeNull();
    expect(resumeStep(rs(['screen', 'done']))).toBeNull(); // no read
  });

  it('resumeStep: an obvious misfit skips research; a research asked for since the read does not', () => {
    const run = (id: number, kind: string, output: unknown = null) => ({ id, kind, state: 'done', intent: null, outputJson: JSON.stringify(output) }) as unknown as RunRow;
    const misfit = run(3, 'screen', { obviousMisfit: true, reason: 'Sales role.' });
    expect(resumeStep([run(1, 'read'), run(2, 'match'), misfit])).toBe('score');
    expect(resumeStep([run(1, 'read'), run(2, 'match'), run(3, 'screen', { obviousMisfit: false, reason: '' })])).toBe('research');
  });

  it('Not the same job on a stopped copy never re-runs the exact check: it carries on (backlog 200)', () => {
    const [A, , B] = [add('Acme', 'Staff Eng'), add('Acme', 'Staff Eng'), add('Acme', 'Staff Eng')];
    f.handle.db.update(jobs).set({ duplicateOf: A }).where(eq(jobs.id, B)).run();
    f.calls.length = 0;
    f.svc.notDuplicate(B);
    expect([f.handle.db.select().from(jobs).where(eq(jobs.id, B)).get()?.duplicateOf, f.calls]).toEqual([null, [{ jobId: B, kind: 'screen' }]]);
  });

  describe('apply-again guards', () => {
    const job = (extra: Partial<typeof jobs.$inferInsert> = {}) => {
      const id = add('Acme', 'Staff Eng');
      if (Object.keys(extra).length) f.handle.db.update(jobs).set(extra).where(eq(jobs.id, id)).run();
      f.calls.length = 0;
      return id;
    };
    const stateOf = (id: number, kind: string) => f.handle.db.select().from(runs).where(and(eq(runs.jobId, id), eq(runs.kind, kind))).get()?.state;
    it('on a job with nothing to override is refused (400) and stores nothing', () => {
      const B = job();
      expect(() => f.svc.applyAgain(B, true)).toThrow(BadRequestException);
      expect([f.handle.db.select().from(jobs).where(eq(jobs.id, B)).get()?.applyAgainAt, f.calls]).toEqual([null, []]);
    });
    it('Undo on a job blocked only via blockedBy (reverse edge) keeps its queued chain; Apply anyway again still works', () => {
      const B = job();
      const A = add('Acme', 'Staff Eng');
      f.handle.db.update(jobs).set({ duplicateOf: B }).where(eq(jobs.id, A)).run();
      apply(A);
      seedRun(f, { jobId: B, kind: 'research', state: 'queued' });
      seedRun(f, { jobId: B, kind: 'score', state: 'queued' });
      f.svc.applyAgain(B, true);
      f.svc.applyAgain(B, false);
      expect([stateOf(B, 'research'), stateOf(B, 'score')]).toEqual(['queued', 'queued']);
      expect(() => f.svc.applyAgain(B, true)).not.toThrow();
    });
    it('off on a job never overridden cancels nothing', () => {
      const B = job({ duplicateOf: add('Acme', 'Staff Eng') });
      seedRun(f, { jobId: B, kind: 'screen', state: 'queued' });
      f.svc.applyAgain(B, false);
      expect(stateOf(B, 'screen')).toBe('queued');
    });
    it('off on a job already in the Inbox leaves its queued re-run alone', () => {
      const B = job();
      f.svc.markIngested(B);
      f.handle.db.update(jobs).set({ duplicateOf: add('Acme', 'Staff Eng') }).where(eq(jobs.id, B)).run();
      f.svc.applyAgain(B, true);
      seedRun(f, { jobId: B, kind: 'score', state: 'queued' });
      f.svc.applyAgain(B, false);
      expect(stateOf(B, 'score')).toBe('queued');
    });
    it('an archived job is refused', () => {
      const B = job();
      f.svc.patch(B, { archived: true });
      expect(() => f.svc.applyAgain(B, true)).toThrow('Restore');
    });
    it.each(['applyAgain', 'notDuplicate'] as const)('%s on a stopped copy whose every step already ran moves it to the Inbox', (how) => {
      const A = add('Acme', 'Staff Eng');
      const B = job({ duplicateOf: A });
      for (const kind of ['match', 'screen', 'research', 'score'] as const) seedRun(f, { jobId: B, kind, state: 'done', output: kind === 'screen' ? { obviousMisfit: false, reason: '' } : null });
      f.calls.length = 0;
      if (how === 'applyAgain') f.svc.applyAgain(B, true); else f.svc.notDuplicate(B);
      // No step is left to run; the stop kept the posts search from being queued (backlog 85).
      expect([f.handle.db.select().from(jobs).where(eq(jobs.id, B)).get()?.status, f.calls]).toEqual(['ingested', [{ jobId: B, kind: 'posts' }]]);
    });
  });

  it('a definite applied copy is named before a pending one, whatever their order', () => {
    const [pending, definite, me] = [add('Acme', 'Staff Eng'), add('Acme', 'Staff Eng'), add('Acme', 'Staff Eng')];
    f.handle.db.insert(applyRuns).values({ jobId: pending, state: 'confirm', createdAt: new Date() }).run(); // first in id order
    apply(definite);
    expect(f.svc.applyBlock(me)).toEqual({ other: definite, pending: false });
    expect(sum(me).blockedBy?.id).toBe(definite);
  });

  it('similarApplied: the newest applied job at the company under another role; never the blocking job or a same-role job', () => {
    const [old, newer, same, me] = [add('Rula', 'Staff Eng, Data'), add('Rula', 'Senior Eng, Billing'), add('Rula', 'Staff Eng'), add('Rula', 'Staff Eng')];
    apply(old);
    f.clock.t += 1000;
    apply(newer);
    apply(same);
    expect(sum(me).similarApplied?.id).toBe(newer);
    expect(sum(me).blockedBy?.id).toBe(same);
    expect(sum(add('Other', 'Staff Eng')).similarApplied).toBeNull();
  });

  it('similarApplied still names an applied job on the same ATS board under another id (it is never judged, but it is noted)', () => {
    const mk = (url: string, title: string) => {
      const id = f.svc.create([url], false).created[0].id;
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'TRM Labs', positionTitle: title, location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null } });
      return id;
    };
    const a = mk('https://jobs.ashbyhq.com/trm-labs/eb560943', 'Staff Agent Engineer - US Remote');
    const me = mk('https://jobs.ashbyhq.com/trm-labs/828b60b2', 'AI Agent Engineer - US Remote');
    apply(a);
    expect(sum(me)).toMatchObject({ similarApplied: { id: a }, copyBlock: false, blockedBy: null });
  });

  it('similarApplied never names the job this one is flagged a copy of', () => {
    const [a, me] = [add('Rula', 'Staff Eng, Data'), add('Rula', 'Billing Eng')];
    apply(a);
    f.handle.db.update(jobs).set({ duplicateOf: a }).where(eq(jobs.id, me)).run();
    expect(sum(me)).toMatchObject({ similarApplied: null, blockedBy: { id: a } });
  });

  it('an applied job is never its own copy (the same-role index lists it)', () => {
    const A = add('Acme', 'Staff Eng');
    apply(A);
    expect(sum(A)).toMatchObject({ copyBlock: false, blockedBy: null });
    expect(f.svc.applyBlock(A)).toBeNull();
  });

  it('similarApplied skips the reverse-flag blocker, the flagged copy when another job blocks, and a dismissed same-role job', () => {
    const [c, d] = [add('Acme', 'Staff Eng'), add('Acme', 'Platform Eng')];
    f.handle.db.update(jobs).set({ duplicateOf: c }).where(eq(jobs.id, d)).run();
    apply(d);
    expect(sum(c)).toMatchObject({ blockedBy: { id: d }, similarApplied: null }); // the reverse-flag blocker, another role
    const [p, s, me] = [add('Rula', 'Platform Eng'), add('Rula', 'Staff Eng'), add('Rula', 'Staff Eng')];
    f.handle.db.update(jobs).set({ duplicateOf: p }).where(eq(jobs.id, me)).run();
    f.handle.db.insert(applyRuns).values({ jobId: p, state: 'confirm', createdAt: new Date() }).run(); // pending
    apply(s); // definite: s blocks, and the flagged p (another role) is not "similar" either
    expect(sum(me)).toMatchObject({ blockedBy: { id: s }, similarApplied: null });
    const [x, y] = [add('Zed', 'Staff Eng'), add('Zed', 'Staff Eng')];
    f.handle.db.update(jobs).set({ notDuplicates: [y] }).where(eq(jobs.id, x)).run();
    apply(y);
    expect(sum(x)).toMatchObject({ blockedBy: null, similarApplied: null }); // a dismissed pair is neither a block nor "similar"
  });

  it('fix 1: a reverse-flag copy is "same" in companyJobs both ways, even unapplied', () => {
    const [c, d] = [add('Acme', 'Staff Eng'), add('Acme', 'Platform Eng')];
    f.handle.db.update(jobs).set({ duplicateOf: c }).where(eq(jobs.id, d)).run();
    expect(f.svc.detail(d).companyJobs!.map((j) => [j.id, j.same])).toEqual([[c, true]]);
    expect(f.svc.detail(c).companyJobs!.map((j) => [j.id, j.same])).toEqual([[d, true]]);
  });

  it('fix 1: similarApplied never names an applied reverse-flag copy of this job', () => {
    const [c, d1, d2] = [add('Acme', 'Staff Eng'), add('Acme', 'Platform Eng'), add('Acme', 'Data Eng')];
    for (const d of [d1, d2]) f.handle.db.update(jobs).set({ duplicateOf: c }).where(eq(jobs.id, d)).run();
    apply(d1);
    f.clock.t += 1000;
    apply(d2);
    expect(sum(c)).toMatchObject({ blockedBy: { id: d1 }, similarApplied: null });
  });

  it('fix 2: a dismissed pair is same:false in companyJobs even with equal role keys', () => {
    const [a, me] = [add('Rula', 'Staff Eng'), add('Rula', 'Staff Eng')];
    f.handle.db.update(jobs).set({ notDuplicates: [a] }).where(eq(jobs.id, me)).run();
    expect(f.svc.detail(me).companyJobs!.map((j) => [j.id, j.same])).toEqual([[a, false]]);
    expect(f.svc.detail(a).companyJobs!.map((j) => [j.id, j.same])).toEqual([[me, false]]);
  });

  it('matchFailed and matchedBy ignore a match from before the newest read', () => {
    const [A, B] = [add('Acme', 'Staff Eng'), add('Acme', 'Platform Eng')];
    seedRun(f, { jobId: B, kind: 'match', state: 'done', output: { copyOf: A, checked: [A], failed: true } });
    seedRun(f, { jobId: B, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: 'Platform Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null } });
    expect(sum(B).matchFailed).toBe(false);
  });

  it('list() is newest first', () => {
    const ids = [add('A', 'x'), add('B', 'y'), add('C', 'z')];
    expect(f.svc.list().jobs.map((j) => j.id)).toEqual([...ids].reverse());
  });

  it('companyJobs is null when the company is unknown (placeholder, poster only), [] when known with no other jobs', () => {
    const conf = add('Confidential', 'Designer');
    add('Confidential', 'Designer');
    const poster = f.svc.create([`https://x.com/p${Math.random().toString(36).slice(2)}`], false).created[0].id;
    seedRun(f, { jobId: poster, kind: 'read', state: 'done', output: { companyName: 'Ladders', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [{ name: 'Ladders', kind: 'aggregator' }], employer: null } });
    expect(f.svc.detail(conf).companyJobs).toBeNull();
    expect(f.svc.detail(poster).companyJobs).toBeNull();
    expect(f.svc.detail(add('Solo Inc', 'Eng')).companyJobs).toEqual([]);
  });

  it('companyJobs: every other job at the company, newest first, same marks the flagged or same-role one', () => {
    const [a, b, me] = [add('Rula', 'Staff Eng'), add('Rula', 'Billing Eng'), add('Rula', 'Staff Eng')];
    add('Other', 'Staff Eng');
    expect(f.svc.detail(me).companyJobs!.map((j) => [j.id, j.same])).toEqual([[b, false], [a, true]]);
  });

  it('companyJobs marks the job this one is flagged a copy of, and one applied by the reverse flag', () => {
    const [a, b, me] = [add('Rula', 'Platform Eng'), add('Rula', 'Billing Eng'), add('Rula', 'Staff Eng')];
    f.handle.db.update(jobs).set({ duplicateOf: a }).where(eq(jobs.id, me)).run();
    f.handle.db.update(jobs).set({ duplicateOf: me }).where(eq(jobs.id, b)).run();
    apply(b);
    expect(f.svc.detail(me).companyJobs!.map((j) => [j.id, j.same])).toEqual([[b, true], [a, true]]);
  });

  it('matchFailed and matchedBy come from the newest done match since the read', () => {
    const [A, B] = [add('Acme', 'Staff Eng'), add('Acme', 'Platform Eng')];
    seedRun(f, { jobId: B, kind: 'match', state: 'done', output: { copyOf: null, checked: [], failed: true } });
    expect(sum(B)).toMatchObject({ matchFailed: true, matchedBy: null });
    seedRun(f, { jobId: B, kind: 'match', state: 'done', output: { copyOf: A, checked: [A], failed: false } });
    f.handle.db.update(jobs).set({ duplicateOf: A }).where(eq(jobs.id, B)).run();
    expect(sum(B)).toMatchObject({ matchFailed: false, matchedBy: 'ai' });
  });

  it('matchConfidence and matchReason carry the judge\'s numbers for its own flag, and nothing for another job\'s match or no confidence', () => {
    const [A, B, C] = [add('Acme', 'Staff Eng'), add('Acme', 'Platform Eng'), add('Acme', 'Data Eng')];
    f.handle.db.update(jobs).set({ duplicateOf: A }).where(eq(jobs.id, B)).run();
    seedRun(f, { jobId: B, kind: 'match', state: 'done', output: { copyOf: A, checked: [A], failed: false, reason: 'same team', confidence: 61 } });
    expect(sum(B)).toMatchObject({ matchConfidence: 61, matchReason: 'same team' });
    seedRun(f, { jobId: B, kind: 'match', state: 'done', output: { copyOf: A, checked: [A], failed: false } });
    expect(sum(B)).not.toHaveProperty('matchConfidence');
    expect(sum(B)).not.toHaveProperty('matchReason');
    seedRun(f, { jobId: B, kind: 'match', state: 'done', output: { copyOf: C, checked: [C], failed: false, reason: 'other', confidence: 90 } });
    expect(sum(B)).not.toHaveProperty('matchConfidence'); // names another job: not this flag's
  });

  it('matchedBy is title for a flag the read set, and a match that named another job is no AI flag', () => {
    const [A, B, C] = [add('Acme', 'Staff Eng'), add('Acme', 'Staff Eng'), add('Acme', 'Platform Eng')];
    f.handle.db.update(jobs).set({ duplicateOf: A }).where(eq(jobs.id, B)).run();
    expect(sum(B).matchedBy).toBe('title');
    seedRun(f, { jobId: B, kind: 'match', state: 'done', output: { copyOf: C, checked: [C], failed: false } });
    expect(sum(B).matchedBy).toBe('title');
  });

  it('matchedBy is title when the titles are equal even if the AI check said same; ai only when the titles differ', () => {
    const [A, same, other] = [add('Acme', 'Staff Eng'), add('Acme', 'Staff Eng'), add('Acme', 'Platform Eng')];
    for (const B of [same, other]) {
      f.handle.db.update(jobs).set({ duplicateOf: A }).where(eq(jobs.id, B)).run();
      seedRun(f, { jobId: B, kind: 'match', state: 'done', output: { copyOf: A, checked: [A], failed: false, confidence: 95 } });
    }
    expect([sum(same).matchedBy, sum(other).matchedBy]).toEqual(['title', 'ai']);
  });

  it('matchedBy is ai when both titles are blank or punctuation-only: no title to compare is no same title', () => {
    const [A, blank, dots] = [add('Acme', ''), add('Acme', ''), add('Acme', '...')];
    for (const [B, orig] of [[blank, A], [dots, A]] as const) {
      f.handle.db.update(jobs).set({ duplicateOf: orig }).where(eq(jobs.id, B)).run();
      seedRun(f, { jobId: B, kind: 'match', state: 'done', output: { copyOf: orig, checked: [orig], failed: false, confidence: 95 } });
    }
    expect([sum(blank).matchedBy, sum(dots).matchedBy]).toEqual(['ai', 'ai']);
  });

  it('appliedPosting: an applied job at the same link key, or whose submitted run landed on it; never itself or an unapplied job', () => {
    const [a, b, c] = [mk('https://x.com/p1'), mk('https://x.com/p2'), mk('https://x.com/p3')];
    expect(f.svc.appliedPosting('https://x.com/p1?utm_source=n', c)?.other ?? null).toBeNull(); // known link, not applied
    apply(a);
    expect(f.svc.appliedPosting('https://x.com/p1?utm_source=n', c)?.other ?? null).toBe(a);
    expect(f.svc.appliedPosting('https://x.com/p1', a)?.other ?? null).toBeNull(); // itself
    expect(f.svc.appliedPosting('nope', c)?.other ?? null).toBeNull();
    f.handle.db.insert(applyRuns).values({ jobId: b, state: 'submitted', fieldsJson: JSON.stringify({ landedUrl: 'https://emp.example/jobs/9?ref=x' }), createdAt: new Date(f.clock.t) }).run();
    expect(f.svc.appliedPosting('https://emp.example/jobs/9', c)?.other ?? null).toBe(b);
    expect(f.svc.appliedPosting('https://emp.example/jobs/8', c)?.other ?? null).toBeNull();
  });

  it.each(['submitting', 'confirm'])('appliedPosting: a run at %s whose page landed on it blocks too (pending counts); a closed run does not', (state) => {
    const [b, c] = [mk('https://x.com/n1'), mk('https://x.com/n2')];
    const land = (jobId: number, st: string, landedUrl: string) => f.handle.db.insert(applyRuns).values({ jobId, state: st, fieldsJson: JSON.stringify({ landedUrl }), createdAt: new Date(f.clock.t) }).run();
    land(b, 'closed', 'https://emp.example/jobs/31'); // never sent: no signal
    land(b, state, 'https://emp.example/jobs/32');
    expect(f.svc.appliedPosting('https://emp.example/jobs/32', c)).toEqual({ other: b, pending: state === 'confirm' });
    expect(f.svc.appliedPosting('https://emp.example/jobs/31', c)?.other ?? null).toBeNull();
  });
  it('appliedPosting ignores a landedUrl that is not a URL string (never throws)', () => {
    const [a, b, c] = [mk('https://x.com/q1'), mk('https://x.com/q2'), mk('https://x.com/q3')];
    apply(a);
    apply(b);
    for (const landedUrl of [5, null, { x: 1 }, 'not a url', '']) {
      f.handle.db.insert(applyRuns).values({ jobId: a, state: 'submitted', fieldsJson: JSON.stringify({ landedUrl }), createdAt: new Date(f.clock.t) }).run();
    }
    f.handle.db.insert(applyRuns).values({ jobId: b, state: 'submitted', fieldsJson: JSON.stringify({ landedUrl: 'https://emp.example/jobs/5' }), createdAt: new Date(f.clock.t) }).run();
    expect(() => f.svc.appliedPosting('https://x.com/q9', c)).not.toThrow();
    expect(f.svc.appliedPosting('https://emp.example/jobs/5', c)?.other ?? null).toBe(b); // a bad row does not hide a good one
  });
  it('appliedPosting skips a row with malformed fields_json: one bad row never throws or hides a good one', () => {
    const [a, b, c] = [mk('https://x.com/m1'), mk('https://x.com/m2'), mk('https://x.com/m3')];
    apply(a);
    apply(b);
    for (const fieldsJson of ['{not json', '', '{"landedUrl": ']) {
      f.handle.db.insert(applyRuns).values({ jobId: a, state: 'submitted', fieldsJson, createdAt: new Date(f.clock.t) }).run();
    }
    f.handle.db.insert(applyRuns).values({ jobId: b, state: 'submitted', fieldsJson: JSON.stringify({ landedUrl: 'https://emp.example/jobs/6' }), createdAt: new Date(f.clock.t) }).run();
    expect(() => f.svc.appliedPosting('https://x.com/m9', c)).not.toThrow();
    expect(f.svc.appliedPosting('https://emp.example/jobs/6', c)?.other ?? null).toBe(b);
  });
  it('ref names another job as a JobRef, null without a readable read, 404 for a missing job', () => {
    const [a, bare] = [add('Acme', 'Staff Eng'), mk('https://x.com/bare')];
    expect(f.svc.ref(a)).toMatchObject({ id: a, company: 'Acme', title: 'Staff Eng' });
    expect(f.svc.ref(bare)).toBeNull();
    expect(() => f.svc.ref(9999)).toThrow(NotFoundException);
  });

  it('stopped is stoppedByFlag even while the flagged job has no readable read (duplicateOf null in the summary)', () => {
    const bare = mk('https://x.com/bare-other'); // no read: jobRef is null
    const b = add('Acme', 'Staff Eng');
    f.handle.db.update(jobs).set({ status: 'initialized', duplicateOf: bare }).where(eq(jobs.id, b)).run();
    expect(sum(b)).toMatchObject({ duplicateOf: null, stopped: true });
    f.handle.db.update(jobs).set({ applyAgainAt: new Date() }).where(eq(jobs.id, b)).run();
    expect(sum(b).stopped).toBe(false);
    f.handle.db.update(jobs).set({ status: 'ingested', applyAgainAt: null }).where(eq(jobs.id, b)).run();
    expect(sum(b).stopped).toBe(false);
  });

  // the copy index is kept while the database is unchanged (data_version: other connections; total_changes: this one) and never served stale.
  describe('the copy index cache', () => {
    const runReads = (fn: () => void) => {
      const spy = vi.spyOn(f.handle.sqlite, 'prepare');
      fn();
      const n = spy.mock.calls.filter(([q]) => /from "runs"/.test(String(q))).length;
      spy.mockRestore();
      return n;
    };
    it('an unchanged database reuses the index: the second list(), detail() and applyBlock read no runs', () => {
      const [a, b] = [add('Acme', 'Staff Eng'), add('Acme', 'Staff Eng')];
      expect(runReads(() => f.svc.list())).toBeGreaterThan(0);
      expect(runReads(() => { f.svc.list(); f.svc.applyBlock(b); f.svc.summariesOf([a]); })).toBe(0);
    });
    it('a write through this connection invalidates: the block appears right after the apply event', () => {
      const [a, b] = [add('Acme', 'Staff Eng'), add('Acme', 'Staff Eng')];
      expect(f.svc.applyBlock(b)).toBeNull();
      apply(a);
      expect(f.svc.applyBlock(b)).toEqual({ other: a, pending: false });
      f.svc.applyAgain(b, true);
      expect(f.svc.applyBlock(b)).toBeNull(); // the job's own column
    });
    it('a commit by another connection invalidates', () => {
      const [a, b] = [add('Acme', 'Staff Eng'), add('Acme', 'Platform Eng')];
      apply(a);
      expect(f.svc.applyBlock(b)).toBeNull();
      const other = new Database(join(f.home, 'jobs.sqlite'));
      try { other.prepare('update jobs set duplicate_of = ? where id = ?').run(a, b); } finally { other.close(); }
      expect(f.svc.applyBlock(b)).toEqual({ other: a, pending: false });
    });
    it('an index built inside a transaction that rolls back is not served afterwards', () => {
      const [a, b] = [add('Acme', 'Staff Eng'), add('Acme', 'Platform Eng')];
      expect(f.svc.applyBlock(b)).toBeNull();
      expect(() => f.handle.db.transaction(() => {
        f.handle.db.update(jobs).set({ duplicateOf: a }).where(eq(jobs.id, b)).run();
        apply(a);
        expect(f.svc.applyBlock(b)).toEqual({ other: a, pending: false });
        throw new Error('rollback');
      })).toThrow('rollback');
      expect(f.svc.applyBlock(b)).toBeNull();
    });
  });

  it('list() reads the runs table a constant number of times, not once per job', () => {
    for (let i = 0; i < 8; i++) add('Acme', `Role ${i}`);
    const spy = vi.spyOn(f.handle.sqlite, 'prepare');
    f.svc.list();
    const reads = spy.mock.calls.filter(([s]) => /from "runs"/.test(String(s)));
    spy.mockRestore();
    expect(reads.length).toBeLessThanOrEqual(2);
  });

  it('runs, status-event and apply-run reads per list() do not grow with the flagged jobs (jobRef rides the index)', () => {
    const reads = () => {
      const spy = vi.spyOn(f.handle.sqlite, 'prepare');
      f.svc.list();
      const n = spy.mock.calls.filter(([s]) => /from "(runs|status_events|apply_runs)"/.test(String(s))).length;
      spy.mockRestore();
      return n;
    };
    const flagged = (n: number) => {
      const first = add('Acme', 'Role 0');
      for (let i = 1; i < n; i++) f.handle.db.update(jobs).set({ duplicateOf: first }).where(eq(jobs.id, add('Acme', `Role ${i}`))).run();
      apply(first);
    };
    flagged(3);
    const few = reads();
    flagged(12);
    expect(reads()).toBe(few);
  });
});

describe('rejected entries name their cause', () => {
  beforeEach(() => { f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run(); });
  /** A job the user commented on, so it backs a rule. */
  const commented = (n: number) => {
    const id = mk(`https://a.com/j/c${n}`);
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', note: `no ${n}` });
    return id;
  };
  const rejected = (jobId: number) => f.svc.list().rejected.find((r) => r.jobId === jobId);
  const why = (ruleId: number) => ({ [`d${ruleId}`]: 'because' });
  /** `rejectedBy`, then the stored score output also carries the why. */
  const rejectWith = (jobId: number, ruleId: number, text: string) => {
    seedRun(f, { jobId, kind: 'score', state: 'done', output: { ...scoreOut(2), dealbreakersHit: [text], learnedHits: [{ id: ruleId, text }], dealbreakerWhy: why(ruleId) } });
    f.scoreDone(jobId, 2);
  };

  it('a job a learned rule rejected lists rule id, text, why, support, move-backs and N', () => {
    f.handle.db.update(profile).set({ learnRuleMin: 3 }).run();
    const rule = seedRule(f, { text: 'No onsite', jobs: [commented(1), commented(2), commented(3)] });
    const mb = mk('https://a.com/j/mb');
    f.svc.moveBack(mb, rejectedBy(f, mb, [{ id: rule, text: 'No onsite' }]));
    const j = mk('https://a.com/j/x');
    rejectWith(j, rule, 'No onsite');
    expect(rejected(j)).toMatchObject({ rule: { id: rule, text: 'No onsite', why: 'because', support: 3, movedBack: 1, min: 3, deleted: false } });
    expect(rejected(j)?.dealbreaker).toBeUndefined();
  });

  it('after the rule is deleted: id null, deleted true', () => {
    const rule = seedRule(f, { text: 'No onsite', jobs: [commented(1)] });
    const j = mk('https://a.com/j/x');
    rejectWith(j, rule, 'No onsite');
    f.handle.db.update(learnedPrefs).set({ state: 'deleted' }).where(eq(learnedPrefs.id, rule)).run();
    expect(rejected(j)?.rule).toEqual({ id: null, text: 'No onsite', why: 'because', support: 0, movedBack: 0, min: 2, deleted: true });
  });

  it('after a rewrite (new lineage): id null, deleted false, the hit text, no why', () => {
    const rule = seedRule(f, { text: 'No onsite', jobs: [commented(1)] });
    const j = mk('https://a.com/j/x');
    rejectWith(j, rule, 'No onsite');
    f.handle.db.update(learnedPrefs).set({ state: 'replaced' }).where(eq(learnedPrefs.id, rule)).run();
    seedRule(f, { text: 'No hybrid' }); // a new lineage of its own
    expect(rejected(j)?.rule).toEqual({ id: null, text: 'No onsite', why: null, support: 0, movedBack: 0, min: 2, deleted: false });
  });

  it('after an unchanged restate: links to the new row', () => {
    const rule = seedRule(f, { text: 'No onsite', jobs: [commented(1)] });
    const j = mk('https://a.com/j/x');
    rejectWith(j, rule, 'No onsite');
    f.handle.db.update(learnedPrefs).set({ state: 'replaced' }).where(eq(learnedPrefs.id, rule)).run();
    const next = seedRule(f, { text: 'No onsite', jobs: [commented(2), commented(3)], lineageId: rule });
    expect(rejected(j)?.rule).toMatchObject({ id: next, text: 'No onsite', support: 2, deleted: false });
  });

  /** Rejected jobs of every kind of cause: `n` of each, so the list has 6n entries. */
  const setup = () => {
    const live = seedRule(f, { text: 'No onsite', jobs: [commented(100), commented(101)] });
    const gone = seedRule(f, { text: 'No hybrid', jobs: [commented(102)] });
    f.handle.db.update(learnedPrefs).set({ state: 'deleted' }).where(eq(learnedPrefs.id, gone)).run();
    return { live, gone };
  };
  let seq = 0;
  const mixed = (n: number, { live, gone } = setup()) => {
    const ids = { rule: [] as number[], chip: [] as number[], both: [] as number[], rated: [] as number[], deleted: [] as number[], rescored: [] as number[] };
    for (let i = 0; i < n; i++) {
      const r = mk(`https://a.com/j/r${seq}-${i}`);
      rejectWith(r, live, 'No onsite');
      ids.rule.push(r);
      const c = mk(`https://a.com/j/c${seq}-${i}`);
      seedRun(f, { jobId: c, kind: 'score', state: 'done', output: { ...scoreOut(2), dealbreakersHit: ['No crypto'] } });
      f.scoreDone(c, 2);
      ids.chip.push(c);
      const b = mk(`https://a.com/j/b${seq}-${i}`);
      rejectedBy(f, b, [{ id: live, text: 'No onsite' }], ['No crypto']);
      ids.both.push(b);
      const u = mk(`https://a.com/j/u${seq}-${i}`);
      rejectWith(u, live, 'No onsite');
      f.handle.db.insert(ratingEvents).values({ jobId: u, kind: 'score', by: 'user', criterion: 'overall', value: 1, at: new Date(f.clock.t) }).run(); // rated as it was dismissed
      ids.rated.push(u);
      const d = mk(`https://a.com/j/d${seq}-${i}`);
      rejectWith(d, gone, 'No hybrid');
      ids.deleted.push(d);
      const x = mk(`https://a.com/j/x${seq}-${i}`);
      rejectWith(x, live, 'No onsite');
      f.clock.t += 60_000;
      seedRun(f, { jobId: x, kind: 'score', state: 'done', output: { ...scoreOut(2), dealbreakersHit: ['No crypto'] } }); // a rescore after the dismissal: ignored
      ids.rescored.push(x);
    }
    seq++;
    return { live, gone, ids };
  };

  it('a list of every kind of cause names each its own', () => {
    const { live, ids } = mixed(2);
    const by = new Map(f.svc.list().rejected.map((r) => [r.jobId, r]));
    expect(by.size).toBe(12);
    for (const j of [...ids.rule, ...ids.rescored]) expect(by.get(j)).toMatchObject({ rule: { id: live, text: 'No onsite', why: 'because', deleted: false } });
    for (const j of ids.chip) expect(by.get(j)).toMatchObject({ dealbreaker: 'No crypto' });
    for (const j of ids.both) expect(by.get(j)).toMatchObject({ dealbreaker: 'No crypto' });
    for (const j of ids.both) expect(by.get(j)?.rule).toBeUndefined();
    // An overall rated by the user at the dismissal: no rule, and its text is not a dealbreaker either.
    for (const j of ids.rated) expect(by.get(j)?.rule).toBeUndefined();
    for (const j of ids.deleted) expect(by.get(j)).toMatchObject({ rule: { id: null, text: 'No hybrid', why: 'because', deleted: true } });
  });

  it('the cause reads of list() (runs, ratings, rules) are the same number of statements for 6 rejected entries as for 24 of every kind of cause', () => {
    const count = () => {
      const spy = vi.spyOn(f.handle.sqlite, 'prepare');
      f.svc.list();
      const n = spy.mock.calls.filter(([q]) => /from "(runs|rating_events|learned_prefs)"/.test(String(q))).length;
      spy.mockRestore();
      return n;
    };
    const base = mixed(1);
    const few = count();
    mixed(1, base);
    mixed(1, base);
    mixed(1, base);
    expect(count()).toBe(few);
  });

  it('a user chip hit lists dealbreaker and no rule', () => {
    const j = mk('https://a.com/j/x');
    seedRun(f, { jobId: j, kind: 'score', state: 'done', output: { ...scoreOut(2), dealbreakersHit: ['No crypto'] } });
    f.scoreDone(j, 2);
    expect(rejected(j)).toMatchObject({ dealbreaker: 'No crypto' });
    expect(rejected(j)?.rule).toBeUndefined();
  });

  it('a chip and a learned rule both hit: the chip is the dealbreaker and no rule is named', () => {
    const rule = seedRule(f, { text: 'No onsite', jobs: [commented(1)] });
    const j = mk('https://a.com/j/x');
    rejectedBy(f, j, [{ id: rule, text: 'No onsite' }], ['No crypto']);
    expect(rejected(j)).toMatchObject({ dealbreaker: 'No crypto' });
    expect(rejected(j)?.rule).toBeUndefined();
  });

  it('a learned hit whose rule row is gone entirely: no rule, and its text is not a dealbreaker', () => {
    const j = mk('https://a.com/j/x');
    rejectWith(j, 9999, 'No onsite');
    expect(rejected(j)?.rule).toBeUndefined();
    expect(rejected(j)?.dealbreaker).toBeUndefined();
  });

  it('requireListed and OK still work on an entry (no cause read there)', () => {
    const j = mk('https://a.com/j/x');
    seedRun(f, { jobId: j, kind: 'score', state: 'done', output: { ...scoreOut(2), dealbreakersHit: ['No crypto'] } });
    f.scoreDone(j, 2);
    const e = rejected(j)!;
    expect(f.svc.okRejected([{ jobId: j, eventId: e.eventId }])).toEqual({ cleared: 1 });
  });
});

describe('auto-dismiss: Skip confirmation (quiet)', () => {
  const quiet = (on: boolean) => f.handle.db.update(profile).set({ autoDismissQuiet: on }).run();
  const scored = (url: string, score: number) => {
    const id = mk(url);
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { score, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] } });
    return id;
  };
  const rating = (id: number) => f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all();

  it('on: a score under the line goes to Done with the note, is not listed, writes no rating row', () => {
    line(true, 5); quiet(true);
    const id = mk();
    f.scoreDone(id, 2);
    expect([status(id).status, status(id).outcome]).toEqual(['done', 'Abandoned']);
    expect(f.svc.detail(id).timeline.at(-1)?.note).toBe(autoDismissNote(2, 5));
    expect(f.svc.list().rejected).toEqual([]);
    expect(rating(id)).toEqual([]);
  });

  it('on: the sweep dismisses without listing', () => {
    line(true, 5); quiet(true);
    const id = scored('https://a.com/j/1', 2);
    expect(f.svc.dismissBelowLine(5)).toEqual({ moved: 1 });
    expect(status(id).status).toBe('done');
    expect(f.svc.list().rejected).toEqual([]);
    expect(rating(id)).toEqual([]);
  });

  it('off: still listed', () => {
    line(true, 5);
    const id = mk();
    f.scoreDone(id, 2);
    expect(f.svc.list().rejected).toMatchObject([{ jobId: id }]);
  });

  it('switching on later hides only later dismissals (2-job fixture)', () => {
    line(true, 5);
    const a = mk('https://a.com/j/1');
    f.scoreDone(a, 2);
    quiet(true);
    const b = mk('https://b.com/j/1');
    f.scoreDone(b, 3);
    expect(f.svc.list().rejected.map((r) => r.jobId)).toEqual([a]);
  });

  it('a hand move back of a quiet dismissal still writes one moved_back row', () => {
    line(true, 5); quiet(true);
    const id = mk();
    f.scoreDone(id, 2);
    f.svc.setStatus(id, 'ingested', 'user');
    expect(rating(id).filter((r) => r.kind === 'moved_back')).toHaveLength(1);
  });
});

describe('Undo within ten minutes', () => {
  const MIN = 60_000;
  const newest = (id: number) => allEvents(id).at(-1)!;
  const inbox = (url?: string) => { const id = mk(url); f.svc.setStatus(id, 'ingested', 'system'); f.clock.t += 1000; return id; };
  const dismissed = () => {
    f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    const id = mk();
    f.scoreDone(id, 3);
    f.clock.t += 1000;
    return { id, eventId: newest(id).id };
  };
  const movedBack = () => {
    const { id, eventId: dismissal } = dismissed();
    f.svc.moveBack(id, dismissal);
    const eventId = newest(id).id;
    f.clock.t += 1000;
    return { id, eventId, dismissal };
  };
  const applyRun = (jobId: number, state: string) => f.handle.db.insert(applyRuns)
    .values({ jobId, state, createdAt: new Date(f.clock.t), startedAt: new Date(f.clock.t), endedAt: state === 'submitted' ? new Date(f.clock.t) : null }).run();
  const refused = (fn: () => unknown, message: string) => expect(fn).toThrow(new BadRequestException(message));

  it('a hand move is taken back at ten minutes, and refused past it', () => {
    const [a, b] = [inbox('https://a.com/j/1'), inbox('https://b.com/j/1')];
    const ea = f.svc.setStatus(a, 'applied', 'user').eventId!;
    f.clock.t += 10 * MIN;
    f.svc.undoMove(a, ea);
    expect(status(a).status).toBe('ingested');
    const eb = f.svc.setStatus(b, 'applied', 'user').eventId!;
    f.clock.t += 10 * MIN + 1;
    refused(() => f.svc.undoMove(b, eb), 'Too late to undo that move');
    refused(() => f.svc.setStatus(b, 'ingested', 'user'), 'Too late to undo that move');
  });

  it("the agent's own send keeps one minute", () => {
    const id = inbox();
    f.svc.setStatus(id, 'applied', 'user', { agentSignal: true });
    f.clock.t += MIN + 1;
    refused(() => f.svc.undoMove(id, newest(id).id), 'Too late to undo that move');
    refused(() => f.svc.setStatus(id, 'ingested', 'user'), 'Too late to undo that move');
  });

  it('a hand "I applied" stays once an application was sent after it, by either way of undoing', () => {
    const id = inbox();
    applyRun(id, 'submitted'); // sent before the move: not this move's business
    f.clock.t += 1000;
    const first = f.svc.setStatus(id, 'applied', 'user').eventId!;
    f.svc.undoMove(id, first);
    const eventId = f.svc.setStatus(id, 'applied', 'user').eventId!;
    f.clock.t += 1000;
    applyRun(id, 'submitted');
    refused(() => f.svc.undoMove(id, eventId), 'An application was sent since, so the job stays in Applied.');
    refused(() => f.svc.setStatus(id, 'ingested', 'user'), 'An application was sent since, so the job stays in Applied.');
    expect(status(id).status).toBe('applied');
  });

  it('a move back is taken back by its event id within ten minutes; with none, within one', () => {
    const { id, eventId, dismissal } = movedBack();
    f.clock.t += 5 * MIN;
    refused(() => f.svc.undoMoveBack(id), 'Too late to undo that.');
    refused(() => f.svc.undoMoveBack(id, dismissal), 'Nothing to undo.');
    f.svc.undoMoveBack(id, eventId);
    expect(status(id).status).toBe('done');
  });

  it('a move back past ten minutes stays', () => {
    const { id, eventId } = movedBack();
    f.clock.t += 10 * MIN;
    refused(() => f.svc.undoMoveBack(id, eventId), 'Too late to undo that.');
  });

  it.each(['confirm', 'submitting', 'submitted'])('a move back stays once an apply run after it is %s', (state) => {
    const { id, eventId } = movedBack();
    applyRun(id, state);
    refused(() => f.svc.undoMoveBack(id, eventId), 'An application may have been sent since, so the job stays in your Inbox.');
    expect(status(id).status).toBe('ingested');
  });

  it('a queued run after a move back has sent nothing: the Undo is taken', () => {
    const { id, eventId } = movedBack();
    applyRun(id, 'queued');
    f.svc.undoMoveBack(id, eventId);
    expect(status(id).status).toBe('done');
  });

  /** A filtered job the person put back in the Inbox from its status menu. */
  const menuBack = () => {
    const { id } = dismissed();
    const eventId = f.svc.setStatus(id, 'ingested', 'user').eventId!;
    f.clock.t += 1000;
    return { id, eventId };
  };

  it.each(['confirm', 'submitting', 'submitted'])('a finished job moved back by its status menu stays once an apply run after it is %s', (state) => {
    const { id, eventId } = menuBack();
    applyRun(id, state);
    refused(() => f.svc.undoMove(id, eventId), 'An application may have been sent since, so the job stays in your Inbox.');
    expect(status(id).status).toBe('ingested');
  });

  it('that move is taken back after a run that sent nothing, and a move that stays out of Finished is taken back with a run at confirm', () => {
    const { id, eventId } = menuBack();
    applyRun(id, 'closed');
    f.svc.undoMove(id, eventId);
    expect(status(id).status).toBe('done');
    const other = inbox('https://b.com/j/1');
    const snooze = f.svc.setStatus(other, 'snoozed', 'user').eventId!;
    applyRun(other, 'confirm');
    f.svc.undoMove(other, snooze);
    expect(status(other).status).toBe('ingested');
  });

  it('OK is not taken back once the job has moved on from its event', () => {
    const { id, eventId } = dismissed();
    f.svc.okRejected([{ jobId: id, eventId }]);
    f.svc.setStatus(id, 'ingested', 'user');
    refused(() => f.svc.undoOk([{ jobId: id, eventId }]), copy.rejected.undoRefused);
    expect(f.handle.db.select().from(ratingEvents).where(and(eq(ratingEvents.jobId, id), eq(ratingEvents.kind, 'ok'))).all()).toHaveLength(1);
  });

  it('an auto-filter after the move refuses its Undo', () => {
    const { id, eventId } = movedBack();
    f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned' });
    refused(() => f.svc.undoMoveBack(id, eventId), 'Nothing to undo.');
    const other = inbox('https://b.com/j/1');
    f.svc.setStatus(other, 'snoozed', 'user');
    const back = f.svc.setStatus(other, 'ingested', 'user').eventId!;
    f.svc.setStatus(other, 'done', 'system', { outcome: 'Abandoned' });
    refused(() => f.svc.undoMove(other, back), 'Nothing to undo.');
  });

  it.each([['date', { followUpOn: '2027-01-05' }], ['reason', { followUpReason: 'Ask Priya' }]])(
    'I applied, the follow-up %s changed, both undone: the Inbox job has none', (_, change) => {
      const id = inbox();
      const eventId = f.svc.setStatus(id, 'applied', 'user').eventId!;
      const { followUpOn, followUpReason } = status(id);
      f.svc.patch(id, change);
      f.svc.patch(id, { followUpOn, followUpReason: followUpReason! }); // the Undo of the edit
      f.svc.undoMove(id, eventId);
      expect(status(id)).toMatchObject({ followUpOn: null, followUpReason: null });
    });

  it('a follow-up changed after I applied still stays when the move is undone', () => {
    const id = inbox();
    const eventId = f.svc.setStatus(id, 'applied', 'user').eventId!;
    f.svc.patch(id, { followUpReason: 'Ask Priya' });
    f.svc.undoMove(id, eventId);
    expect(status(id).followUpReason).toBe('Ask Priya');
  });
});

it('a posts run is never a step: no progress, no error, no failed step on the summary', () => {
  const id = f.svc.create(['https://example.com/jobs/1'], false).created[0].id;
  const listed = () => f.svc.list().jobs.find((j) => j.id === id)!;
  seedRun(f, { jobId: id, kind: 'posts', state: 'running' });
  expect(listed().progress).toBeUndefined();
  seedRun(f, { jobId: id, kind: 'posts', state: 'failed', errorKind: 'unknown', error: 'boom' });
  expect(listed().error).toBeUndefined();
});
