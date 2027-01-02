import { type Career, type JobResumeCall, type Job, type ResumeAskCall, type StoredMatch } from '@jh/shared';
import { Logger, NotFoundException } from '@nestjs/common';
import { eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoldersFor } from '../ai-tools/ai-tools.service';
import { putCareer, readCareer } from '../career/state';
import { applyRuns, jobs, profile, resumeDrafts, resumes, runs, sentResumes, skillList, skillMatches, statusEvents } from '../db/schema';
import { JobsService } from '../jobs/jobs.service';
import type { PipelineService } from '../pipeline/pipeline.service';
import { HOLD } from '../skills/test-helpers';
import { hashOf } from '../skills/state';
import { JobResumeService } from './job-resume.service';
import { ai, h, holdPrints, line, printer, record, resumesSvc, setCheck, setRecord, start, stop, TEXT } from './wording.test-helpers';

const JOB: Job = { id: 'j1', source: 'resume', status: 'in', onResume: 'yes', heads: { resume: { title: 'Engineer', employer: 'Initech', place: '', dates: 'Feb 2021 - May 2024' } }, picks: {}, skills: [], lines: [line('b1', 'Ran 5 servers.'), line('b2', 'Wrote the deploy scripts.'), line('b3', 'Fixed the build.')] };
const career = (more: Partial<Career> = {}): Career => ({ ...record(), jobs: [JOB], ...more });
const JOB_TEXT = TEXT.replace('SKILLS', 'EXPERIENCE\nEngineer\nInitech • Feb 2021 - May 2024\n• Ran 5 servers.\n• Wrote the deploy scripts.\n• Fixed the build.\nSKILLS');
const item = { name: 'PostgreSQL', need: 'required' as const, importance: 'core' as const, options: [{ skill: 'PostgreSQL', match: 'yes' as const, evidence: 'Postgres', listSkill: 'Postgres', proven: true }], similarOk: false, quote: 'PostgreSQL' };
const MATCH: StoredMatch = { items: [item], mainLanguage: null, kindOfWork: null };
const REPLY: JobResumeCall = { rewords: [{ lineId: 'b2', text: 'Wrote the deploy scripts as well.', terms: [], reason: 'The post asks for it.' }], adds: [], moves: [], outs: [{ lineId: 'b3', reason: 'Not asked.' }], homes: [] };
const WRITTEN = 'Wrote the deploy scripts as well.';

let svc: JobResumeService;
let clock: number;
let jobsSvc: JobsService;
const now = () => (clock += 1);
const NO_FOLDERS: ReturnType<FoldersFor> = { servers: [], refused: false };
const make = () => new JobResumeService(h, resumesSvc, jobsSvc, { state: () => ({ aiPaused: undefined, inFlightAi: 0 }) } as unknown as PipelineService, ai.models, now, {} as never, () => NO_FOLDERS);
const addJob = (id: number, companyName: string, positionTitle: string, applied?: number) => {
  const at = new Date(1);
  h.db.insert(jobs).values({ id, url: `https://jobs.example/${id}`, urlKey: `k${id}`, status: applied ? 'applied' : 'new', statusChangedAt: at, createdAt: at }).run();
  h.db.insert(runs).values({ jobId: id, kind: 'read', state: 'done', createdAt: at, outputJson: JSON.stringify({ companyName, positionTitle, technologies: ['PostgreSQL'], description: 'Build services.', location: null, workMode: null, salary: null, benefits: [], companyClaims: [] }) }).run();
  h.db.insert(skillMatches).values({ jobId: id, replyJson: JSON.stringify(MATCH) }).run();
  if (applied) h.db.insert(statusEvents).values({ jobId: id, fromStatus: 'new', toStatus: 'applied', at: new Date(applied) }).run();
};

beforeEach(async () => {
  await start();
  clock = 1000;
  h.db.update(profile).set({ resumeText: JOB_TEXT }).where(eq(profile.id, 1)).run();
  putCareer(h, { resumeHash: hashOf(JOB_TEXT), careerJson: JSON.stringify(career()) });
  addJob(10, 'Quietloom', 'Staff Engineer');
  addJob(11, 'Globex', 'Editor');
  addJob(12, 'Hooli', 'Writer');
  ai.plan = () => REPLY;
  jobsSvc = new JobsService(h, { state: () => ({}) } as never, now);
  svc = make();
});
afterEach(() => {
  svc.onModuleDestroy();
  stop();
});

/** What is left of a deleted resume: that there was one. */
const DELETED = expect.objectContaining({ state: 'deleted', draftJson: null, undoJson: null, undoPdf: null, findingAt: null, error: null });
const draftRow = (jobId: number) => h.db.select().from(resumeDrafts).where(eq(resumeDrafts.jobId, jobId)).get();
const approvedRow = (jobId: number) => h.db.select().from(resumes).where(eq(resumes.jobId, jobId)).get();
const settled = (jobId: number) => vi.waitFor(() => expect(draftRow(jobId)?.findingAt ?? null).toBeNull());
const called = (n: number) => vi.waitFor(() => expect(ai.of('jobResume')).toHaveLength(n));
const printed = (n: number) => vi.waitFor(() => expect(printer).toHaveBeenCalledTimes(n));
const made = async (jobId = 10) => {
  await svc.make(jobId);
  await settled(jobId);
  return svc.get(jobId);
};
const shown = async (jobId = 10) => {
  const { review } = await svc.get(jobId);
  return { updatedAt: review!.updatedAt!, hash: review!.hash! };
};
const approve = async (jobId = 10) => svc.approve(jobId, await shown(jobId));
const approvedOne = async (jobId = 10) => {
  await made(jobId);
  return approve(jobId);
};
const reopened = async (jobId = 10) => {
  await approvedOne(jobId);
  return svc.reopen(jobId);
};
const failed = async (jobId = 10) => {
  ai.plan = () => new Error('boom');
  await made(jobId);
  ai.plan = () => REPLY;
};
const holdRun = async (jobId = 10) => {
  ai.plan = () => HOLD;
  await svc.make(jobId);
  await called(1);
};
/** What only a + or a figure may write, and 247's own rows. */
const untouched = () => [readCareer(h).careerJson, readCareer(h).version, h.db.select().from(profile).get()!.version, h.db.select().from(skillList).all(),
  h.db.select().from(resumes).where(isNull(resumes.jobId)).all(), h.db.select().from(resumeDrafts).where(isNull(resumeDrafts.jobId)).all()];

describe('a job resume (backlog 248)', () => {
  it('is made from the post and the general resume, and prints nothing', async () => {
    const before = untouched();
    const v = await made();
    expect(v).toMatchObject({ state: 'draft', company: 'Quietloom', title: 'Staff Engineer', error: null, cannot: null, approved: null, edited: false, undo: null, same: null });
    expect(v.review!.draft!.changes.map((c) => [c.kind, c.lineId])).toEqual([['reworded', 'b2'], ['out', 'b3']]);
    const doc = JSON.stringify(v.review!.doc);
    expect([doc.includes(WRITTEN), doc.includes('Fixed the build.'), v.review!.gaps.length, v.review!.jobs.length, v.review!.lists]).toEqual([true, false, 1, 1, [{ id: 'l1', label: 'Databases' }]]);
    expect(ai.of('jobResume')[0].prompt).toContain('Build services.');
    expect(printer).not.toHaveBeenCalled();
    expect(untouched()).toEqual(before);
  });

  it('the AI call holds no name, phone, email, address or city (J8)', async () => {
    // Lines off the general resume are sent too.
    const off = [line('b4', 'Ran the front desk at 77 Elm Street.'), line('b5', 'Ran the night desk.')].map((l) => ({ ...l, off: true as const }));
    setRecord(career({ summary: [{ ...line('s1', 'I build web services.'), text: 'I build web services in Springfield.' }], jobs: [{ ...JOB, lines: [...JOB.lines, ...off] }] }));
    await made();
    const { prompt } = ai.of('jobResume')[0];
    expect(prompt).toContain('Ran the night desk.');
    for (const hidden of ['Alex', 'Doe', '555-0100', 'alex@example.com', 'Springfield', 'Elm Street']) expect(prompt).not.toContain(hidden);
  });

  it('a term switched off with x is not offered', async () => {
    h.db.insert(resumeDrafts).values({ jobId: null, updatedAt: new Date(1), dismissedJson: '["postgresql"]' }).run();
    const v = await made();
    expect(v.review!.draft!.terms).toEqual([]);
  });

  it.each([
    ['the post is not read', () => h.db.delete(runs).where(eq(runs.jobId, 10)).run(), 'Create resume needs the job post. It is not read yet.', null],
    ['the link is another post of a job (289)', () => {
      h.db.update(jobs).set({ status: 'done', outcome: 'Abandoned', duplicateOf: 11 }).where(eq(jobs.id, 10)).run();
      h.db.insert(statusEvents).values({ jobId: 10, fromStatus: 'initialized', toStatus: 'done', outcome: 'Abandoned', note: 'duplicate', at: new Date(2) }).run();
    }, 'This link is another post of a job you have. Make the resume on that job.', null],
    ['the general resume cannot be built', () => setRecord(career({ jobs: [{ ...JOB, lines: JOB.lines.slice(1) }] })), 'This line of your file has no place', 'career'],
  ])('make is refused and says why when %s', async (_, arrange, reason, action) => {
    arrange();
    const v = await svc.get(10);
    expect(v.cannot).toEqual({ reason: expect.stringContaining(reason), action });
    await expect(svc.make(10)).rejects.toThrow(reason);
    expect([draftRow(10), ai.calls.length]).toEqual([undefined, 0]);
  });

  it('a job that does not exist is a 404', async () => {
    await expect(svc.make(99)).rejects.toThrow(NotFoundException);
  });

  it('two presses of Create start one run', async () => {
    ai.plan = () => HOLD;
    const [a, b] = await Promise.allSettled([svc.make(10), svc.make(10)]);
    await called(1);
    expect([a.status, b.status, ai.of('jobResume').length]).toEqual(['fulfilled', 'rejected', 1]);
  });

  it('a failed run says why, logs counts only, and Create works again', async () => {
    const log = vi.spyOn(Logger.prototype, 'warn');
    await failed();
    expect(await svc.get(10)).toMatchObject({ state: 'failed', error: 'Boom.' });
    expect(JSON.stringify(log.mock.calls)).not.toContain('boom');
    log.mockRestore();
    expect((await made()).state).toBe('draft');
  });

  it('a paused AI fails the run with no call', async () => {
    const paused = new JobResumeService(h, resumesSvc, jobsSvc, { state: () => ({ aiPaused: { kind: 'ai_auth', message: 'x' } }) } as unknown as PipelineService, ai.models, now, {} as never, () => NO_FOLDERS);
    await paused.make(10);
    await settled(10);
    expect([draftRow(10)!.state, ai.calls.length]).toEqual(['failed', 0]);
  });

  it('Stop leaves nothing, and the late reply writes nothing; the other job lands (J9)', async () => {
    ai.plan = () => HOLD;
    await svc.make(10);
    await called(1);
    await svc.make(11);
    await called(2);
    expect(await svc.stop(10)).toMatchObject({ state: 'none', error: null });
    ai.of('jobResume')[0].reply(REPLY);
    ai.of('jobResume')[1].reply(REPLY);
    await settled(11);
    expect([draftRow(10), draftRow(11)!.state]).toEqual([undefined, 'ready']);
  });

  it('Create again after Stop: the first run\'s reply is not the new one\'s', async () => {
    await holdRun();
    await svc.stop(10);
    await svc.make(10);
    await called(2);
    ai.of('jobResume')[0].reply(REPLY);
    await new Promise((done) => setTimeout(done, 30));
    expect(draftRow(10)).toMatchObject({ draftJson: null, state: 'none', findingAt: expect.any(Date) });
  });

  it('Delete during a run stops it; its reply brings no row back', async () => {
    await holdRun();
    expect(await svc.delete(10)).toMatchObject({ state: 'none' });
    expect(ai.of('jobResume')[0].signal.aborted).toBe(true);
    ai.of('jobResume')[0].reply(REPLY);
    await new Promise((done) => setTimeout(done, 30));
    expect(draftRow(10)).toEqual(DELETED);
  });

  it('a stopped run that fails late does not fail the run after it', async () => {
    let fail!: (e: Error) => void;
    const real = resumesSvc.jobDoc.bind(resumesSvc);
    const jobDoc = vi.spyOn(resumesSvc, 'jobDoc');
    // Create reads the document twice before its run does: once to start, once for the view.
    jobDoc.mockImplementationOnce(real).mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    ai.plan = () => HOLD;
    await svc.make(10);
    await svc.stop(10);
    await svc.make(10);
    await called(1);
    fail(new Error('late'));
    await new Promise((done) => setTimeout(done, 30));
    expect(draftRow(10)).toMatchObject({ state: 'none', error: null, findingAt: expect.any(Date) });
  });

  it('Create, a failure and a restart each move the job in the list', async () => {
    const at = () => draftRow(10)!.updatedAt.getTime();
    await failed();
    const first = at();
    ai.plan = () => HOLD;
    await svc.make(10);
    const second = at();
    await called(2);
    ai.of('jobResume')[1].fail(new Error('again'));
    await settled(10);
    const third = at();
    await svc.make(10);
    const fourth = at();
    make().onModuleInit();
    expect([second > first, third > second, fourth > third, at() > fourth]).toEqual([true, true, true, true]);
  });

  it.each([
    ['the upload read anew', true],
    ['a new file not read yet', false],
  ])('%s while the run is out: nothing lands', async (_, read) => {
    await holdRun();
    const text = `${JOB_TEXT}\n`;
    h.db.update(profile).set({ resumeText: text }).run();
    if (read) putCareer(h, { resumeHash: hashOf(text) });
    ai.of('jobResume')[0].reply(REPLY);
    await settled(10);
    expect(draftRow(10)).toMatchObject({ state: 'failed', draftJson: null, error: 'Your resume changed.' });
  });

  it('Stop of a resume made again after a Delete still says that there was one (backlog 251)', async () => {
    await made();
    await svc.delete(10);
    ai.plan = () => HOLD;
    expect((await svc.make(10)).state).toBe('making');
    expect((await svc.stop(10)).state).toBe('none');
    expect(draftRow(10)).toEqual(DELETED);
    ai.plan = () => REPLY;
    expect((await made()).state).toBe('draft');
    await svc.make(11);
    await svc.stop(11);
    expect(draftRow(11)).toBeUndefined();
  });

  it('a draft that cannot be read is failed with what to do, and Delete removes it alone', async () => {
    await made();
    await made(11);
    h.db.update(resumeDrafts).set({ draftJson: '{', undoJson: '{' }).where(eq(resumeDrafts.jobId, 10)).run();
    expect(await svc.get(10)).toMatchObject({ state: 'failed', error: 'The resume could not be read. Delete it and create it again.', unreadable: true, review: null, undo: null });
    await svc.delete(10);
    expect([draftRow(10), draftRow(11)!.state]).toEqual([DELETED, 'ready']);
  });

  it('a restart fails every job that was making, and no other row', async () => {
    await made(12);
    ai.plan = () => HOLD;
    await svc.make(10);
    await svc.make(11);
    h.db.insert(resumeDrafts).values({ jobId: null, updatedAt: new Date(1), findingAt: new Date(1) }).run();
    svc.onModuleDestroy();
    svc = make();
    svc.onModuleInit();
    expect([10, 11].map((id) => [draftRow(id)!.state, draftRow(id)!.error, draftRow(id)!.findingAt])).toEqual([['failed', 'Stopped by a restart.', null], ['failed', 'Stopped by a restart.', null]]);
    expect([draftRow(12)!.state, h.db.select().from(resumeDrafts).where(isNull(resumeDrafts.jobId)).get()!.findingAt]).toEqual(['ready', new Date(1)]);
  });

  it('the switch off while the run is out: the reply is dropped', async () => {
    await holdRun();
    putCareer(h, { enabled: false });
    ai.of('jobResume')[0].reply(REPLY);
    await settled(10);
    expect(draftRow(10)).toMatchObject({ state: 'failed', draftJson: null });
  });

  it('a ready draft follows the record: a change whose line changed is dropped and counted', async () => {
    await made();
    setRecord(career({ jobs: [{ ...JOB, lines: [JOB.lines[0], { ...JOB.lines[1], text: 'Wrote deploy tools.' }, JOB.lines[2]] }] }));
    const v = await svc.get(10);
    expect([v.review!.draft!.removed, v.review!.draft!.changes.map((c) => c.lineId)]).toEqual([1, ['b3']]);
    expect(draftRow(10)!.recordVersion).toBe(readCareer(h).version);
    expect((await svc.get(10)).review!.draft!.removed).toBe(1);
  });

  it('Approve writes only the job\'s two rows (J3), and keeps what Changes and Edit need', async () => {
    await made();
    const before = untouched();
    const v = await approve();
    expect(untouched()).toEqual(before);
    expect(v).toMatchObject({ state: 'approved', review: null, undo: { was: 'approve' }, approved: { outdated: null } });
    expect([v.approved!.gaps.length, v.approved!.draft!.changes.length, v.approved!.contact!.name]).toEqual([1, 2, 'Alex Doe']);
    expect(approvedRow(10)!.approvedText).toContain(WRITTEN);
    expect(await svc.pdf(10, 'approved')).toMatchObject({ name: 'AD-Quietloom-10.pdf', bytes: approvedRow(10)!.approvedPdf });
  });

  it.each([
    ['another updatedAt', (s: { updatedAt: number; hash: string }) => ({ ...s, updatedAt: s.updatedAt + 1 })],
    ['another hash', (s: { updatedAt: number; hash: string }) => ({ ...s, hash: 'x' })],
  ])('Approve with %s is refused and writes nothing (J4)', async (_, other) => {
    await made();
    await expect(svc.approve(10, other(await shown()))).rejects.toThrow('It changed. Look again.');
    // Refused before a print is made for it.
    expect([approvedRow(10), draftRow(10)!.state, printer.mock.calls.length]).toEqual([undefined, 'ready', 0]);
  });

  const underHeldPrint = async (change: () => unknown) => {
    await made();
    const open = holdPrints();
    const run = svc.approve(10, await shown());
    const outcome = run.then(() => 'approved', (e: Error) => e.message);
    await printed(1);
    change();
    open();
    return outcome;
  };
  it.each([
    ['a line the draft changed (I5)', () => setRecord(career({ jobs: [{ ...JOB, lines: [JOB.lines[0], { ...JOB.lines[1], text: 'Wrote deploy tools.' }, JOB.lines[2]] }] }))],
    ['a line it did not', () => setRecord(career({ summary: [{ ...line('s1', 'I build web services.'), text: 'I build APIs.' }] }))],
    ['the upload', () => h.db.update(profile).set({ resumeText: `${JOB_TEXT}\n` }).run()],
    ['the draft', () => h.db.update(resumeDrafts).set({ updatedAt: new Date(5) }).where(eq(resumeDrafts.jobId, 10)).run()],
    ['the switch', () => putCareer(h, { enabled: false })],
  ])('Approve while %s changes under the print: refused, nothing written (J4)', async (_, change) => {
    expect(await underHeldPrint(change)).toBe('It changed. Look again.');
    expect([approvedRow(10), draftRow(10)!.state]).toEqual([undefined, 'ready']);
  });

  it('while Approve prints, Approve, Delete, Keep, Reopen, Undo and a save are 409', async () => {
    await reopened();
    const open = holdPrints();
    const run = approve();
    await printed(2);
    await vi.waitFor(async () => await expect(svc.delete(10)).rejects.toThrow('This resume is being approved.'));
    for (const call of [() => svc.approve(10, { updatedAt: 1, hash: 'h' }), () => svc.keep(10), () => svc.reopen(10), () => svc.undo(10, { was: 'approve', at: 1 }), () => svc.put(10, { updatedAt: 1, changes: [], answer: null, yes: null })])
      await expect(call()).rejects.toThrow('This resume is being approved.');
    open();
    await run;
    expect((await svc.delete(10)).state).toBe('none');
  });

  it('a print that fails its check writes nothing', async () => {
    await made();
    setCheck({ ok: false, pages: 1, why: 'order' });
    await expect(approve()).rejects.toThrow('The printed resume did not pass its check: The PDF did not come out right.');
    await expect(svc.pdf(10, 'draft')).rejects.toThrow('did not pass its check');
    expect([approvedRow(10), draftRow(10)!.state]).toEqual([undefined, 'ready']);
    setCheck({ ok: true, pages: 1 });
    expect((await approve()).state).toBe('approved');
  });

  it('an open question blocks Approve and Download (J6)', async () => {
    ai.plan = () => ({ ...REPLY, rewords: [{ ...REPLY.rewords[0], text: 'Led the deploy scripts.' }] });
    await made();
    await expect(approve()).rejects.toThrow('Answer the question about');
    await expect(svc.pdf(10, 'draft')).rejects.toThrow('Answer the question about');
    expect([approvedRow(10), printer.mock.calls.length]).toEqual([undefined, 0]);
  });

  it('a later edit of the record, the draft or the upload changes no byte of the copy (J5)', async () => {
    await approvedOne();
    const copy = approvedRow(10);
    setRecord(career({ jobs: [{ ...JOB, lines: [{ ...JOB.lines[0], text: 'Ran 6 servers.' }, ...JOB.lines.slice(1)] }] }));
    const v = await svc.get(10);
    expect(v.approved!.outdated).toEqual({ serious: true, what: 'a number changed' });
    await svc.reopen(10);
    await svc.keep(10);
    h.db.update(profile).set({ resumeText: `${JOB_TEXT}\n` }).run();
    // Nothing is claimed while no document can be built.
    expect(await svc.get(10)).toMatchObject({ state: 'approved', cannot: { action: 'career' }, approved: { outdated: null } });
    expect(approvedRow(10)).toEqual(copy);
  });

  it('Undo of a first Approve gives the draft back and drops the copy; an older message undoes nothing', async () => {
    await made();
    const draft = draftRow(10)!.draftJson;
    const { undo } = await approve();
    await expect(svc.undo(10, { ...undo!, at: undo!.at - 1 })).rejects.toThrow('It changed.');
    await expect(svc.undo(10, { ...undo!, was: 'keep' })).rejects.toThrow('It changed.');
    // Another copy than the one Approve wrote stays.
    const at = approvedRow(10)!.approvedAt;
    h.db.update(resumes).set({ approvedAt: new Date(1) }).where(eq(resumes.jobId, 10)).run();
    await expect(svc.undo(10, undo!)).rejects.toThrow('It changed.');
    h.db.update(resumes).set({ approvedAt: at }).where(eq(resumes.jobId, 10)).run();
    expect(await svc.undo(10, undo!)).toMatchObject({ state: 'draft', approved: null, undo: null });
    expect([approvedRow(10), draftRow(10)!.draftJson, draftRow(10)!.undoJson]).toEqual([undefined, draft, null]);
  });

  it('Undo of a second Approve puts the earlier copy back, byte for byte', async () => {
    await reopened();
    const first = approvedRow(10);
    setRecord(career({ summary: [{ ...line('s1', 'I build web services.'), text: 'I build APIs.' }] }));
    const { undo } = await approve();
    expect(approvedRow(10)!.approvedText).toContain('I build APIs.');
    await svc.undo(10, undo!);
    expect(approvedRow(10)).toEqual(first);
    expect(draftRow(10)).toMatchObject({ state: 'ready', undoPdf: null });
  });

  it('Edit brings the approved draft back rebased on today, with no AI call; Keep drops it and Undo brings it back', async () => {
    await approvedOne();
    expect((await svc.get(10)).edited).toBe(false);
    setRecord(career({ jobs: [{ ...JOB, lines: [JOB.lines[0], { ...JOB.lines[1], text: 'Wrote deploy tools.' }, JOB.lines[2]] }] }));
    const v = await svc.reopen(10);
    expect(v).toMatchObject({ state: 'draft', undo: null, edited: false, approved: { outdated: { serious: false, what: 'some wording changed' } } });
    expect([v.review!.draft!.changes.map((c) => c.lineId), v.review!.draft!.removed, ai.of('jobResume').length]).toEqual([['b3'], 1, 1]);
    const changes = JSON.parse(draftRow(10)!.draftJson!);
    changes.changes[0] = { ...changes.changes[0], status: 'old' };
    h.db.update(resumeDrafts).set({ draftJson: JSON.stringify(changes) }).where(eq(resumeDrafts.jobId, 10)).run();
    expect((await svc.get(10)).edited).toBe(true);
    const kept = await svc.keep(10);
    expect(kept).toMatchObject({ state: 'approved', review: null, undo: { was: 'keep' } });
    expect(await svc.undo(10, kept.undo!)).toMatchObject({ state: 'draft', edited: true });
  });

  it('Delete takes the job\'s two rows and no other job\'s (J9)', async () => {
    await reopened(10);
    await reopened(11);
    const other = [draftRow(11), approvedRow(11)];
    await svc.delete(10);
    expect([draftRow(10), approvedRow(10)]).toEqual([DELETED, undefined]);
    await expect(svc.delete(10)).rejects.toThrow('It changed');
    expect([draftRow(11), approvedRow(11)]).toEqual(other);
  });

  // Design 5: each state against each press. `ok` names the presses that pass.
  const STATES: [string, () => Promise<unknown>, string[]][] = [
    ['none', async () => undefined, ['make']],
    ['making', () => holdRun(), ['stop', 'delete']],
    ['failed', () => failed(), ['make', 'delete']],
    ['draft', () => made(), ['approve', 'delete', 'pdf draft']],
    ['approved', () => approvedOne(), ['reopen', 'undo', 'delete', 'pdf approved']],
    ['approved with a newer draft', () => reopened(), ['approve', 'keep', 'delete', 'pdf draft', 'pdf approved']],
  ];
  it.each(STATES)('the presses %s takes', async (_, arrive, ok) => {
    await arrive();
    const slot = () => JSON.parse(draftRow(10)?.undoJson ?? 'null') as { was: 'approve'; at: number } | null;
    const presses: [string, () => Promise<unknown>][] = [
      ['make', () => svc.make(10)],
      ['stop', () => svc.stop(10)],
      ['approve', async () => svc.approve(10, (await svc.get(10)).review ? await shown() : { updatedAt: 1, hash: 'h' })],
      ['undo', () => svc.undo(10, slot() ?? { was: 'approve', at: 1 })],
      ['reopen', () => svc.reopen(10)],
      ['keep', () => svc.keep(10)],
      ['delete', () => svc.delete(10)],
      ['pdf draft', () => svc.pdf(10, 'draft')],
      ['pdf approved', () => svc.pdf(10, 'approved')],
    ];
    const tables = () => JSON.stringify([h.db.select().from(resumeDrafts).all(), h.db.select().from(resumes).all()]);
    const passed: string[] = [];
    for (const [name, press] of presses) {
      const kept = [h.db.select().from(resumeDrafts).all(), h.db.select().from(resumes).all()];
      const before = tables();
      const status = await press().then(() => 200, (e: { getStatus?: () => number }) => e.getStatus?.() ?? 500);
      if (status === 200) passed.push(name);
      else expect([name, status, tables()]).toEqual([name, 409, before]);
      // Each press meets the state as it was.
      svc.onModuleDestroy();
      h.db.delete(resumeDrafts).run();
      h.db.delete(resumes).run();
      for (const row of kept[0]) h.db.insert(resumeDrafts).values(row as never).run();
      for (const row of kept[1]) h.db.insert(resumes).values(row as never).run();
      svc = make();
    }
    expect(passed.sort()).toEqual([...ok].sort());
  });

  it('off: every press is a 404 and writes nothing (J7)', async () => {
    await reopened();
    putCareer(h, { enabled: false });
    const before = [draftRow(10), approvedRow(10)];
    for (const call of [() => svc.list(), () => svc.get(10), () => svc.make(10), () => svc.stop(10), () => svc.approve(10, { updatedAt: 1, hash: 'h' }), () => svc.undo(10, { was: 'keep', at: 1 }), () => svc.reopen(10), () => svc.keep(10), () => svc.delete(10), () => svc.pdf(10, 'approved')])
      await expect(call()).rejects.toThrow(NotFoundException);
    expect([draftRow(10), approvedRow(10)]).toEqual(before);
  });

  it('the list has every job with its state, newest first, and no PDF is read', async () => {
    for (const id of [13, 14, 15]) addJob(id, `Co${id}`, 'Engineer');
    addJob(16, 'Vandelay', 'Engineer');
    addJob(17, 'Umbrella', 'Engineer');
    await approvedOne(10);
    await approvedOne(11);
    await made(12);
    await reopened(13);
    await failed(14);
    ai.plan = () => HOLD;
    await svc.make(15);
    setRecord(career({ jobs: [{ ...JOB, lines: [{ ...JOB.lines[0], text: 'Ran 6 servers.' }, ...JOB.lines.slice(1)] }] }));
    const prepare = vi.spyOn(h.sqlite, 'prepare');
    const rows = await svc.list();
    const sql = prepare.mock.calls.map(([q]) => q).join('\n');
    prepare.mockRestore();
    expect(sql).toContain('approved_json');
    expect(sql).not.toMatch(/_pdf/);
    const number = { serious: true, what: 'a number changed' };
    expect(rows.map((r) => [r.jobId, r.company, r.state, r.outdated])).toEqual([
      [15, 'Co15', 'making', null], [14, 'Co14', 'failed', null], [13, 'Co13', 'draft', number], [12, 'Hooli', 'draft', null], [11, 'Globex', 'approved', number], [10, 'Quietloom', 'approved', number],
    ]);
    // Read again only when the record, the upload or the row moved.
    const built = vi.spyOn(resumesSvc, 'docNow');
    await svc.list();
    expect(built).toHaveBeenCalledTimes(1);
    built.mockClear();
    setRecord(career());
    expect((await svc.list()).find((r) => r.jobId === 10)!.outdated).toBeNull();
    expect(built).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['the upload', () => {
      const text = JOB_TEXT.replace('SUMMARY', 'PROFILE');
      h.db.update(profile).set({ resumeText: text }).run();
      putCareer(h, { resumeHash: hashOf(text) });
    }, { serious: false, what: 'some wording changed' }],
    ['the application details', () => h.db.update(profile).set({ applyJson: JSON.stringify({ fullName: 'Alex Doe', phone: '555-0199', email: 'alex@example.com', city: 'Springfield' }) }).run(), { serious: true, what: 'your contact details changed' }],
  ])('the list reads a copy again when %s changed', async (_, change, outdated) => {
    await approvedOne();
    expect((await svc.list())[0].outdated).toBeNull();
    change();
    expect((await svc.list())[0].outdated).toEqual(outdated);
  });

  it('the list reads a copy again when the LinkedIn name changed', async () => {
    await approvedOne();
    await svc.list();
    const built = vi.spyOn(resumesSvc, 'docNow');
    h.db.update(profile).set({ linkedinName: 'Lex Doe' }).run();
    await svc.list();
    expect(built).toHaveBeenCalledTimes(2);
  });

  it('the approved copy starts its count of dropped changes again', async () => {
    await made();
    setRecord(career({ jobs: [{ ...JOB, lines: [JOB.lines[0], { ...JOB.lines[1], text: 'Wrote deploy tools.' }, JOB.lines[2]] }] }));
    expect((await svc.get(10)).review!.draft!.removed).toBe(1);
    expect((await approve()).approved!.draft!.removed).toBe(0);
  });

  describe('Ask for a change (backlog 250)', () => {
    const say = (o: Partial<ResumeAskCall>): ResumeAskCall => ({ rewords: [], adds: [], moves: [], outs: [], backs: [], no: 'none', ...o });
    const TO = say({ rewords: [{ lineId: 'b1', text: 'Led 5 servers.' }] });
    const ask = async (reply: ResumeAskCall | Error | typeof HOLD, jobId = 10, text = 'Praise the servers') => {
      ai.plan = () => reply;
      return svc.ask(jobId, { updatedAt: (await shown(jobId)).updatedAt, text });
    };
    const out = async (jobId = 10) => {
      const before = ai.of('resumeAsk').length;
      const answer = ask(HOLD, jobId);
      await vi.waitFor(() => expect(ai.of('resumeAsk')).toHaveLength(before + 1));
      return { answer, call: ai.of('resumeAsk')[before] };
    };
    const words = async (jobId = 10) => (await svc.get(jobId)).review!.draft!.changes.map((c) => [c.lineId, c.text]);
    const WAS = [['b2', WRITTEN], ['b3', '']];

    it('changes the draft, and writes nothing else', async () => {
      await made();
      await made(11);
      const [all, other] = [untouched(), draftRow(11)];
      const answer = await ask(TO);
      expect(answer).toMatchObject({ said: 'Changed 1 line. It has a question for you.', done: true, view: { state: 'draft' } });
      expect(answer.view.asking).toBeUndefined();
      expect(answer.view.review!.draft!.changes.at(-1)).toMatchObject({ id: answer.show, lineId: 'b1', text: 'Led 5 servers.', reason: 'You asked: "Praise the servers"', ask: { words: ['Led'], ok: false } });
      await expect(approve()).rejects.toThrow('Answer the question about Led first.');
      expect([untouched(), draftRow(11)]).toEqual([all, other]);
    });

    it('sends the draft as it prints, and no contact (A7)', async () => {
      await made();
      await ask(say({ no: 'unclear' }), 10, 'Put alex@example.com on it');
      const { prompt } = ai.of('resumeAsk')[0];
      expect(prompt).toContain(`"now":"${WRITTEN}"`);
      expect(prompt).not.toMatch(/alex@example|555-0100|Alex Doe/);
    });

    it('lands on the draft as it then stands: what was saved meanwhile stays (A5)', async () => {
      await made();
      const { answer, call } = await out();
      expect((await svc.get(10)).asking).toBe(true);
      const { review } = await svc.get(10);
      await svc.put(10, { updatedAt: review!.updatedAt!, answer: null, yes: null, changes: [
        ...review!.draft!.changes.map((c) => ({ id: c.id, text: c.text, checked: null, status: c.status, ok: !!c.ask?.ok })),
        { lineId: 'b1', text: 'Ran 5 servers alone.', checked: null, status: 'new', ok: false, typed: true }] });
      call.reply(say({ rewords: [{ lineId: 'b1', text: 'Ran 5 servers.' }, { lineId: 'b2', text: 'Wrote deploy scripts.' }] }));
      expect((await answer).said).toBe('Changed 1 line. 1 line with your words stays.');
      expect(await words()).toEqual([['b2', 'Wrote deploy scripts.'], ['b3', ''], ['b1', 'Ran 5 servers alone.']]);
    });

    it('one at a time per job; Approve waits for it; another job has its own (A6)', async () => {
      await made();
      await made(11);
      const one = await out();
      const two = await out(11);
      const at = await shown();
      await expect(svc.ask(10, { updatedAt: at.updatedAt, text: 'x' })).rejects.toThrow('A change is being made.');
      await expect(svc.approve(10, at)).rejects.toThrow('A change is being made.');
      await svc.stopAsk(10);
      expect(one.call.signal.aborted).toBe(true);
      one.call.fail(new Error('aborted'));
      expect(await one.answer).toMatchObject({ said: 'Stopped. Nothing changed.', done: false });
      two.call.reply(TO);
      expect((await two.answer).done).toBe(true);
      expect([await words(), (await words(11)).length]).toEqual([WAS, 3]);
      expect((await approve()).state).toBe('approved');
    });

    it('a request after Stop is not ended by the late reply of the first', async () => {
      await made();
      const one = await out();
      await svc.stopAsk(10);
      const two = await out();
      one.call.reply(TO);
      await one.answer;
      expect((await svc.get(10)).asking).toBe(true);
      two.call.reply(say({ rewords: [{ lineId: 'b2', text: 'Wrote deploy scripts.' }] }));
      await two.answer;
      expect((await words())[0]).toEqual(['b2', 'Wrote deploy scripts.']);
    });

    it.each([
      ['Delete', () => svc.delete(10)],
      ['the switch off', () => void putCareer(h, { enabled: false })],
      ['another file, read', () => {
        h.db.update(profile).set({ resumeText: `${JOB_TEXT}\n` }).where(eq(profile.id, 1)).run();
        putCareer(h, { resumeHash: hashOf(`${JOB_TEXT}\n`) });
      }],
      ['a new file', () => void h.db.update(profile).set({ resumeText: `${JOB_TEXT}\n` }).where(eq(profile.id, 1)).run()],
    ])('%s while it is out: nothing lands', async (_, act) => {
      await made();
      const { answer, call } = await out();
      await act();
      const then = draftRow(10);
      call.reply(TO);
      await answer.catch(() => undefined);
      expect(draftRow(10)).toEqual(then);
    });
    it('Keep while it is out: nothing lands', async () => {
      await reopened();
      const { answer, call } = await out();
      await svc.keep(10);
      expect(call.signal.aborted).toBe(true);
      const then = draftRow(10);
      call.reply(TO);
      expect((await answer).done).toBe(false);
      expect(draftRow(10)).toEqual(then);
    });

    it('a failure says why, changes nothing, and logs counts only; the next one works', async () => {
      await made();
      const then = draftRow(10);
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      expect(await ask(new Error('boom'))).toMatchObject({ said: expect.stringMatching(/Nothing changed\.$/), done: false });
      expect(draftRow(10)).toEqual(then);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('Praise');
      expect((await ask(TO)).done).toBe(true);
    });

    it('a window that is behind is told', async () => {
      await made();
      await expect(svc.ask(10, { updatedAt: 1, text: 'x' })).rejects.toThrow('Changed in another window.');
      await expect(svc.ask(11, { updatedAt: 1, text: 'x' })).rejects.toThrow('It changed. Look again.');
      expect(ai.of('resumeAsk')).toHaveLength(0);
    });

    it('gives the general resume beside the draft', async () => {
      await made();
      const { general, doc } = (await svc.get(10)).review!;
      const texts = (d: typeof doc) => d!.sections.flatMap((s) => s.blocks).flatMap((b) => ('text' in b ? [b.text] : []));
      expect(texts(general!)).toEqual(expect.arrayContaining(['Wrote the deploy scripts.', 'Fixed the build.']));
      expect(texts(doc)).not.toContain('Fixed the build.');
    });
  });

  it('a check mark is not an edit', async () => {
    await reopened();
    const draft = JSON.parse(draftRow(10)!.draftJson!);
    draft.changes[0] = { ...draft.changes[0], checked: draft.changes[0].text };
    h.db.update(resumeDrafts).set({ draftJson: JSON.stringify(draft) }).where(eq(resumeDrafts.jobId, 10)).run();
    expect((await svc.get(10)).edited).toBe(false);
  });

  it.each([['its words', { approvedJson: '{' }], ['its changes', { draftJson: '{"draft":1}' }]])('a copy whose %s cannot be read breaks neither the list nor another job', async (_, bad) => {
    await approvedOne(10);
    await approvedOne(11);
    h.db.update(resumes).set(bad).where(eq(resumes.jobId, 10)).run();
    setRecord(career({ jobs: [{ ...JOB, lines: [{ ...JOB.lines[0], text: 'Ran 6 servers.' }, ...JOB.lines.slice(1)] }] }));
    expect((await svc.list()).map((r) => [r.jobId, r.state, r.outdated?.what ?? null])).toEqual([[11, 'approved', 'a number changed'], [10, 'approved', null]]);
    expect(await svc.get(10)).toMatchObject({ state: 'approved', approved: { draft: null, outdated: null } });
    await expect(svc.reopen(10)).rejects.toThrow('The kept copy cannot be edited.');
  });

  it('a send not confirmed is not an application', async () => {
    addJob(20, 'Quietloom', 'Editor');
    h.db.insert(applyRuns).values({ jobId: 20, state: 'confirm', createdAt: new Date(5_000) }).run();
    expect((await svc.get(10)).same).toBeNull();
  });

  it('names the latest other job of the company that was applied to', async () => {
    addJob(20, 'Quietloom', 'Editor', 5_000);
    addJob(21, 'Quietloom', 'Designer', 9_000);
    addJob(22, 'Quietloom', 'Tester');
    expect((await svc.get(10)).same).toEqual({ jobId: 21, title: 'Designer', at: new Date(9_000).toISOString(), more: 1 });
    expect((await svc.get(11)).same).toBeNull();
  });

  it('approving again over a copy whose file was cleaned up keeps the new file (backlog 251)', async () => {
    await reopened();
    h.db.update(resumes).set({ approvedPdf: Buffer.alloc(0), fileCleanedAt: new Date(1) }).where(eq(resumes.jobId, 10)).run();
    expect((await approve()).approved?.cleaned).toBeUndefined();
    expect([approvedRow(10)!.approvedPdf.length > 0, approvedRow(10)!.fileCleanedAt]).toEqual([true, null]);
  });

  it('one print serves two asks for the same document, and the next ask prints again', async () => {
    await made();
    const open = holdPrints();
    const both = [svc.pdf(10, 'draft'), svc.pdf(10, 'draft')];
    await printed(1);
    open();
    await Promise.all(both);
    await svc.pdf(10, 'draft');
    expect(printer).toHaveBeenCalledTimes(2);
  });
});

describe('a resume that was sent (backlog 249)', () => {
  const press = (jobId = 10) => {
    h.db.update(jobs).set({ status: 'ingested' }).where(eq(jobs.id, jobId)).run();
    return jobsSvc.setStatus(jobId, 'applied', 'user').eventId!;
  };

  it('is locked as approved, whatever draft waits over it, and Undo of the move gives all of it back', async () => {
    await reopened();
    const before = await svc.get(10);
    const file = approvedRow(10)!.approvedPdf;
    const event = press();
    const view = await svc.get(10);
    expect([view.state, view.approved, view.review, view.undo]).toEqual(['sent', null, null, null]);
    const { doc, draft, ids, gaps, contact: header } = before.approved!;
    expect(view.sent).toMatchObject({ source: 'job', copy: { doc, draft, ids, gaps, contact: header } });
    expect(await svc.sentFile(10, view.sent!.id)).toEqual({ mimeType: 'application/pdf', bytes: file });
    expect(await svc.list()).toEqual([expect.objectContaining({ jobId: 10, state: 'sent', at: view.sent!.at, outdated: null })]);
    const rows = () => [draftRow(10), approvedRow(10)];
    const was = rows();
    const { updatedAt, hash } = { updatedAt: before.review!.updatedAt!, hash: before.review!.hash! };
    for (const act of [() => svc.make(10), () => svc.put(10, { updatedAt, changes: [] } as never), () => svc.approve(10, { updatedAt, hash }), () => svc.reopen(10), () => svc.keep(10), () => svc.undo(10, { was: 'approve', at: 1 }), () => svc.delete(10), () => svc.ask(10, { updatedAt, text: 'x' })])
      await expect(act()).rejects.toThrow('This resume was sent, so it cannot be changed.');
    expect(rows()).toEqual(was);
    jobsSvc.undoMove(10, event);
    expect(await svc.get(10)).toEqual(before);
  });

  it('a send while a change is being made (250): the reply lands nowhere, and says why', async () => {
    await reopened();
    const { updatedAt } = await shown();
    ai.plan = () => HOLD;
    const answer = svc.ask(10, { updatedAt, text: 'Praise the servers' });
    await vi.waitFor(() => expect(ai.of('resumeAsk')).toHaveLength(1));
    const was = draftRow(10);
    press();
    ai.of('resumeAsk')[0].reply({ rewords: [{ lineId: 'b1', text: 'Led 5 servers.' }], adds: [], moves: [], outs: [], backs: [], no: 'none' });
    expect(await answer).toMatchObject({ said: 'This resume was sent, so it cannot be changed. Nothing changed.', done: false, view: { state: 'sent', review: null } });
    expect(draftRow(10)).toEqual(was);
  });

  it('a send while Approve prints refuses that Approve', async () => {
    await reopened();
    const was = approvedRow(10);
    const open = holdPrints();
    const run = approve().then(() => 'approved', (e: Error) => e.message);
    await printed(2);
    press();
    open();
    expect(await run).toBe('This resume was sent, so it cannot be changed.');
    expect(approvedRow(10)).toEqual(was);
  });

  it('a general one that went out is shown with the state the job has, and locks nothing', async () => {
    await approvedOne();
    const doc = JSON.parse(approvedRow(10)!.approvedJson);
    h.db.insert(sentResumes).values({ jobId: 10, source: 'general', name: 'AD-Resume.pdf', mimeType: 'application/pdf', file: Buffer.from('x'), text: approvedRow(10)!.approvedText, docJson: JSON.stringify(doc), attachedAt: new Date(1), sentAt: new Date(2) }).run();
    const { contact } = (await svc.get(10)).approved!;
    const view = await svc.get(10);
    expect([view.state, view.approved !== null]).toEqual(['approved', true]);
    expect(view.sent).toMatchObject({ source: 'general', name: 'AD-Resume.pdf', at: new Date(2).toISOString(), copy: { doc, contact, draft: null, ids: {}, gaps: [] } });
    await svc.reopen(10);
  });

  it('an uploaded file has no words to show, and one only attached is not sent', async () => {
    const row = { jobId: 11, source: 'uploaded' as const, name: 'cv.docx', mimeType: 'application/msword', file: Buffer.from('x'), attachedAt: new Date(1) };
    const attached = h.db.insert(sentResumes).values(row).returning({ id: sentResumes.id }).get().id;
    expect((await svc.get(11)).sent).toBeNull();
    await expect(svc.sentFile(11, attached)).rejects.toThrow(NotFoundException);
    h.db.insert(sentResumes).values({ ...row, sentAt: new Date(2) }).run();
    expect((await svc.get(11)).sent).toMatchObject({ name: 'cv.docx', copy: null });
  });

  it('says how an approved copy is out of date', async () => {
    await approvedOne();
    expect([await svc.outOfDate(10), await svc.outOfDate(11)]).toEqual([null, null]);
    setRecord(career({ jobs: [{ ...JOB, lines: [{ ...JOB.lines[0], text: 'Ran 6 servers.' }, ...JOB.lines.slice(1)] }] }));
    expect(await svc.outOfDate(10)).toEqual({ serious: true, what: 'a number changed' });
  });

  // Backlog 298: the copy that went out keeps what it went out with, whatever the record now holds.
  it('a certification added or changed after the send leaves the sent copy as it was', async () => {
    await reopened();
    const before = await svc.get(10);
    const file = approvedRow(10)!.approvedPdf;
    press();
    const cert = (over: Partial<{ issuer: string; year: string }> = {}) => ({ id: 'x1', source: 'you' as const, status: 'in' as const, name: 'AWS Certified Solutions Architect', issuer: 'Amazon Web Services', year: '2023', ...over });
    for (const record of [career({ certifications: [cert()] }), career({ certifications: [cert({ issuer: 'CompTIA', year: '2024' })] })]) {
      setRecord(record);
      const view = await svc.get(10);
      expect([view.state, view.approved]).toEqual(['sent', null]);
      expect(view.sent!.copy!.doc).toEqual(before.approved!.doc);
      expect(await svc.sentFile(10, view.sent!.id)).toEqual({ mimeType: 'application/pdf', bytes: file });
      expect(await svc.list()).toEqual([expect.objectContaining({ jobId: 10, state: 'sent', outdated: null })]);
    }
  });

  // The same record against a copy that has not gone out is out of date, and says which certification moved.
  it('an approved copy is out of date when a certification changes', async () => {
    const cert = (over: Partial<{ issuer: string; year: string }> = {}) => ({ id: 'x1', source: 'you' as const, status: 'in' as const, name: 'AWS Certified Solutions Architect', issuer: 'Amazon Web Services', year: '2023', ...over });
    setRecord(career({ certifications: [cert()] }));
    await approvedOne();
    expect(await svc.outOfDate(10)).toBeNull();
    setRecord(career({ certifications: [cert({ issuer: 'CompTIA', year: '2024' })] }));
    expect(await svc.outOfDate(10)).toEqual({ serious: true, what: 'your AWS Certified Solutions Architect certification changed' });
    setRecord(career());
    expect(await svc.outOfDate(10)).toEqual({ serious: true, what: 'your AWS Certified Solutions Architect certification is gone' });
  });
});
