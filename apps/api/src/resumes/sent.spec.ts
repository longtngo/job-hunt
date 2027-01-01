import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { putCareer } from '../career/state';
import { openDb, type DbHandle } from '../db/db';
import { applyRuns, jobs, profile, resumes, runs, sentResumes, statusEvents } from '../db/schema';
import { JobsService } from '../jobs/jobs.service';
import { resumeFor } from './current';
import { dropSent, isLocked, lastSent, noteAttached, recordSent, sentFile } from './sent';

const ACME = { id: 1, company: 'Acme' };

describe('what went to an employer (backlog 249)', () => {
  let home: string;
  let h: DbHandle;
  let svc: JobsService;
  let now: number;
  const approve = (jobId: number | null, text: string, ms: number) => {
    const row = { approvedJson: `{"of":"${text}"}`, approvedText: text, approvedPdf: Buffer.from(text), approvedHash: 'x', approvedAt: new Date(ms), updatedAt: new Date(ms) };
    if (jobId !== null) h.db.delete(resumes).where(eq(resumes.jobId, jobId)).run();
    h.db.insert(resumes).values({ ...row, jobId }).run();
  };
  const addJob = (id: number, status = 'ingested', from = 'initialized') => {
    h.db.insert(jobs).values({ id, url: `https://jobs.example/${id}`, urlKey: `k${id}`, status, statusChangedAt: new Date(1), createdAt: new Date(1) }).run();
    h.db.insert(statusEvents).values({ jobId: id, fromStatus: from, toStatus: status, at: new Date(1) }).run();
    h.db.insert(runs).values({ jobId: id, kind: 'read', state: 'done', createdAt: new Date(1), outputJson: JSON.stringify({ companyName: 'Acme', positionTitle: 'Engineer', technologies: [], description: 'D', location: null, workMode: null, salary: null, benefits: [], companyClaims: [] }) }).run();
  };
  const attach = (ms: number, job: typeof ACME | null = ACME) => noteAttached(h, ACME, resumeFor(h, home, job), new Date(ms));
  const sent = (jobId = 1) => h.db.select().from(sentResumes).where(eq(sentResumes.jobId, jobId)).all().filter((r) => r.sentAt).map((r) => [r.source, r.text, r.file.toString()]);

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'jh-sent-'));
    h = await openDb(home);
    now = 1000;
    svc = new JobsService(h, { state: () => ({}) } as never, () => now);
    h.db.update(profile).set({ applyJson: JSON.stringify({ fullName: 'Alex Doe' }) }).where(eq(profile.id, 1)).run();
    putCareer(h, { enabled: true });
    addJob(1);
  });
  afterEach(() => {
    h.close();
    rmSync(home, { recursive: true, force: true });
  });

  it('"I applied" keeps the approved copy; nothing done to the resume after that changes it, and Undo takes it back', () => {
    approve(1, 'OWN', 5);
    const { eventId } = svc.setStatus(1, 'applied', 'user');
    expect(sent()).toEqual([['job', 'OWN', 'OWN']]);
    expect(lastSent(h, 1)).toMatchObject({ name: 'AD-Acme-1.pdf', docJson: '{"of":"OWN"}', sentAt: new Date(1000) });
    expect(isLocked(h, 1)).toBe(true);
    approve(1, 'LATER', 2000);
    expect(sent()).toEqual([['job', 'OWN', 'OWN']]);
    svc.undoMove(1, eventId!);
    expect([sent(), isLocked(h, 1)]).toEqual([[], false]);
  });

  it('the Inbox\'s own way back takes it too, and a second press keeps what was attached', () => {
    approve(null, 'GENERAL', 5);
    approve(1, 'OWN', 5);
    attach(10, null);
    svc.setStatus(1, 'applied', 'user');
    expect(sent()).toEqual([['general', 'GENERAL', 'GENERAL']]);
    expect(isLocked(h, 1)).toBe(false); // the job's own did not go out
    svc.setStatus(1, 'ingested', 'user');
    expect(sent()).toEqual([]);
    svc.setStatus(1, 'applied', 'user');
    expect(sent()).toEqual([['general', 'GENERAL', 'GENERAL']]);
  });

  it('the move in the timeline says that its resume is known, and no other move does', () => {
    approve(1, 'OWN', 5);
    svc.setStatus(1, 'applied', 'user');
    svc.setStatus(1, 'screening', 'user');
    expect(svc.detail(1).timeline.map((e) => [e.toStatus, e.resumeSent])).toEqual([['ingested', undefined], ['applied', true], ['screening', undefined]]);
  });

  it('what was attached wins, in its words of then, unless the job\'s own was approved after it', () => {
    approve(1, 'FIRST', 5);
    attach(10);
    approve(null, 'GENERAL', 20);
    svc.setStatus(1, 'applied', 'user');
    expect(sent()).toEqual([['job', 'FIRST', 'FIRST']]);
    addJob(2);
    noteAttached(h, { id: 2, company: 'Acme' }, resumeFor(h, home, null), new Date(30));
    approve(2, 'OWN2', 40);
    svc.setStatus(2, 'applied', 'user');
    expect(sent(2)).toEqual([['job', 'OWN2', 'OWN2']]);
  });

  it.each([
    ['a job with no resume of its own and nothing attached', () => undefined, {}],
    ['the switch off', () => { approve(1, 'OWN', 5); attach(10); putCareer(h, { enabled: false }); }, {}],
    ["Apply for me's own send", () => approve(1, 'OWN', 5), { agentSignal: true }],
    ['a round added', () => approve(1, 'OWN', 5), { keepFollowUp: true as const }],
    ['a job Apply for me may have sent', () => { approve(1, 'OWN', 5); h.db.insert(applyRuns).values({ jobId: 1, state: 'confirm', createdAt: new Date(1) } as never).run(); }, {}],
  ])('%s: nothing is recorded', (_, before, opts) => {
    before();
    svc.setStatus(1, 'applied', 'user', opts);
    expect(sent()).toEqual([]);
  });

  it('a later stage counts as the first word of it, and a move on from Applied, or back to it from Done, does not', () => {
    approve(1, 'OWN', 5);
    svc.setStatus(1, 'screening', 'user');
    expect(sent()).toHaveLength(1);
    addJob(2);
    svc.setStatus(2, 'applied', 'user');
    approve(2, 'OWN2', 5);
    svc.setStatus(2, 'interviewing', 'user');
    svc.setStatus(2, 'done', 'user', { outcome: 'Rejected' });
    svc.setStatus(2, 'applied', 'user');
    expect(sent(2)).toEqual([]);
    addJob(3);
    approve(3, 'OWN3', 5);
    svc.setStatus(3, 'done', 'user', { outcome: 'Abandoned' });
    svc.setStatus(3, 'applied', 'user');
    expect(sent(3)).toEqual([['job', 'OWN3', 'OWN3']]);
  });

  it('a snooze between does not hide that the job was applied to', () => {
    approve(1, 'OWN', 5);
    addJob(2);
    svc.setStatus(2, 'applied', 'user');
    approve(2, 'OWN2', 5);
    for (const id of [1, 2]) {
      svc.setStatus(id, 'snoozed', 'user', { snoozeForever: true });
      svc.setStatus(id, 'applied', 'user');
    }
    expect([sent(1), sent(2)]).toEqual([[['job', 'OWN', 'OWN']], []]);
  });

  it('a send with no move (287) is recorded and dropped by its id, and only a sent one of that job', () => {
    addJob(2);
    approve(1, 'OWN', 5);
    attach(10);
    const id = recordSent(h, ACME, { statusEventId: null, at: new Date(20) })!;
    dropSent(h, 2, id);
    expect(sentFile(h, 2, id)).toBeUndefined();
    expect(sentFile(h, 1, id)?.file.toString()).toBe('OWN');
    dropSent(h, 1, id);
    expect(sent()).toEqual([]);
    const attached = h.db.select().from(sentResumes).get()!;
    dropSent(h, 1, attached.id);
    expect([h.db.select().from(sentResumes).all().length, sentFile(h, 1, attached.id)]).toEqual([1, undefined]);
  });
});
