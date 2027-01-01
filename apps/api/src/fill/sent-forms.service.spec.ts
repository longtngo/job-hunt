import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FillSend, FillSent } from '@jh/shared';
import { putCareer } from '../career/state';
import { chatMessages, jobPosts, jobs, ratingEvents, resumes, runs, sentForms, sentResumes, statusEvents } from '../db/schema';
import { resumeFor } from '../resumes/current';
import { noteAttached } from '../resumes/sent';
import { SentFormsService } from './sent-forms.service';
import { setup, type Setup } from './test-fill';

const PAGE = 'https://job-boards.greenhouse.io/acme/jobs/123';
const AT = '2026-12-31T20:14:00.000Z';
let s: Setup;
let svc: SentFormsService;
beforeEach(async () => {
  s = await setup();
  svc = new SentFormsService(s.h, s.now, s.jobs, s.links, s.home);
});
afterEach(() => { svc.onModuleDestroy(); s.close(); });

const send = (o: Partial<FillSend> = {}): FillSend => ({
  key: randomUUID(), pageUrl: PAGE, title: 'Job Application for Engineer at Acme', at: AT, confirmed: 'site', selfId: 0,
  answers: [{ label: 'Full name', value: 'Ada', from: 'details' }, { label: 'Why us?', value: 'Because.', long: true, from: 'ai', changed: true }, { label: 'Website', value: '' }], ...o,
});
/** A job as the app makes one: with its first event. */
const addJob = (url: string) => {
  const id = s.job(url);
  s.h.db.insert(statusEvents).values({ jobId: id, fromStatus: null, toStatus: 'initialized', at: new Date(1) }).run();
  s.h.db.insert(statusEvents).values({ jobId: id, fromStatus: 'initialized', toStatus: 'ingested', at: new Date(2) }).run();
  return id;
};
const status = (id: number) => s.h.db.select({ s: jobs.status }).from(jobs).where(eq(jobs.id, id)).get()!.s;
const rows = () => s.h.db.select().from(sentForms).all();
/** Every table that a send may touch, as it is stored. */
const all = () => JSON.stringify([jobs, statusEvents, ratingEvents, sentResumes, sentForms, resumes, runs].map((t) => s.h.db.select().from(t).all()));
const state = (r: FillSent) => ('state' in r ? r.state : r);

describe('a submitted form (backlog 287)', () => {
  it('saves the answers and moves the job, once however often it is told', () => {
    const id = addJob(PAGE);
    const b = send();
    const r = svc.save(b);
    expect(r).toEqual({ id: 1, job: { id, title: expect.any(String), company: expect.any(String) }, state: 'applied', stage: 'Applied', answers: 2 });
    expect([svc.save(b), svc.save({ ...b, confirmed: null })]).toEqual([r, r]);
    expect(rows()).toHaveLength(1);
    const d = s.jobs.detail(id);
    expect(d.timeline.at(-1)).toMatchObject({ toStatus: 'applied', form: 1 });
    expect(d.sentForms).toEqual([{ id: 1, at: AT, state: 'sent', by: 'site', moved: true, host: 'job-boards.greenhouse.io', pageUrl: PAGE, file: null, selfId: 0, answers: b.answers }]);
  });

  it.each(['ingested', 'initialized', 'snoozed', 'done', 'archived'])('a job that was %s is as it was after Undo', async (from) => {
    const id = addJob(PAGE);
    if (from === 'initialized') {
      s.h.db.update(jobs).set({ status: 'initialized' }).where(eq(jobs.id, id)).run();
      s.h.db.update(runs).set({ state: 'running' }).where(eq(runs.jobId, id)).run(); // still being read
    }
    if (from === 'snoozed') s.jobs.setStatus(id, 'snoozed', 'user', { snoozeForever: true });
    if (from === 'done') s.jobs.setStatus(id, 'done', 'user', { outcome: 'Rejected' });
    if (from === 'archived') s.jobs.patch(id, { archived: true });
    const before = all();
    const b = send();
    expect(state(svc.save(b))).toBe('applied');
    expect(s.h.db.select().from(jobs).where(eq(jobs.id, id)).get()).toMatchObject({ status: 'applied', archivedAt: null });
    s.time += 60_000;
    await svc.undo(b.key);
    expect(all()).toBe(before);
  });

  it('a job whose steps ended while it was in Applied goes to To decide on Undo, and is not stuck', async () => {
    const id = addJob(PAGE);
    s.h.db.update(jobs).set({ status: 'initialized' }).where(eq(jobs.id, id)).run();
    const b = send();
    svc.save(b);
    for (const kind of ['match', 'screen', 'research', 'score']) s.h.db.insert(runs).values({ jobId: id, kind, state: 'done', createdAt: new Date(s.time), finishedAt: new Date(s.time), outputJson: '{}' }).run();
    expect(await svc.undo(b.key)).toEqual({ stage: 'To decide' });
    expect(status(id)).toBe('ingested');
  });

  it.each(['applied', 'screening', 'offered'] as const)('a job in %s keeps its stage, and both records', async (to) => {
    const id = addJob(PAGE);
    svc.save(send());
    if (to !== 'applied') s.jobs.setStatus(id, to, 'user');
    const before = all();
    const b = send();
    expect(state(svc.save(b))).toBe('kept');
    expect([status(id), s.jobs.detail(id).sentForms?.map((f) => f.moved)]).toEqual([to, [true, undefined]]);
    await svc.undo(b.key);
    expect(all()).toBe(before);
  });

  it('told late, of a job finished since it was sent: saved, and it stays finished', () => {
    const id = addJob(PAGE);
    s.jobs.setStatus(id, 'applied', 'user');
    s.jobs.setStatus(id, 'done', 'user', { outcome: 'Rejected' });
    expect(svc.save(send({ at: new Date(s.now() - 60_000).toISOString() }))).toMatchObject({ state: 'kept' });
    expect(status(id)).toBe('done');
    expect(state(svc.save(send({ at: new Date(s.now() + 60_000).toISOString() })))).toBe('applied');
  });

  it('a question told again after the no on the job page stays answered; the site\'s own word is taken', () => {
    const id = addJob(PAGE);
    const b = send({ confirmed: null });
    svc.save(b);
    svc.answer(id, 1, false);
    svc.save(b);
    expect(rows()[0].state).toBe('dropped');
    expect(state(svc.save({ ...b, confirmed: 'site' }))).toBe('applied');
  });

  it('snoozed after applying stays snoozed', () => {
    const id = addJob(PAGE);
    s.jobs.setStatus(id, 'applied', 'user');
    s.jobs.setStatus(id, 'snoozed', 'user', { snoozeForever: true });
    expect(svc.save(send())).toMatchObject({ state: 'kept', stage: 'Snoozed' });
  });

  it('Undo is refused once the job moved on, and nothing is written', async () => {
    const id = addJob(PAGE);
    const b = send();
    svc.save(b);
    s.jobs.setStatus(id, 'screening', 'user');
    const before = all();
    await expect(svc.undo(b.key)).rejects.toThrow('moved since');
    expect(all()).toBe(before);
  });

  it('a page that only may be a job\'s is asked about: nothing is saved before the yes, and no other id is believed', () => {
    const id = addJob('https://acme.test/careers?gh_jid=555');
    const other = addJob('https://acme.test/other');
    const b = send({ pageUrl: 'https://apply.test/x?gh_jid=555' });
    // The job number alone, on another site.
    s.h.db.update(jobs).set({ url: 'https://job-boards.greenhouse.io/acme/jobs/555', urlKey: 'k555' }).where(eq(jobs.id, id)).run();
    expect(svc.save(b)).toEqual({ maybe: { id, title: expect.any(String), company: expect.any(String) } });
    expect(svc.save({ ...b, jobId: other })).toHaveProperty('maybe');
    expect([rows(), status(id), status(other)]).toEqual([[], 'ingested', 'ingested']);
    expect(svc.save({ ...b, jobId: id })).toMatchObject({ state: 'applied', job: { id } });
  });

  it('no job: nothing saved, and the one with that title is named to ask about', () => {
    expect(svc.save(send({ pageUrl: 'https://acme.test/none', title: 'Nothing like it' }))).toEqual({ none: true });
    expect(rows()).toEqual([]);
  });

  it('not confirmed: saved and asked on the job page; counts as maybe applied; the site\'s later word answers it', () => {
    const id = addJob(PAGE);
    const b = send({ confirmed: null });
    expect(svc.save(b)).toMatchObject({ state: 'open', stage: 'To decide' });
    expect([status(id), s.jobs.detail(id).sentForms?.[0].state]).toEqual(['ingested', 'open']);
    // A second press with other answers: still the one record, with the newest.
    svc.save({ ...b, answers: [{ label: 'Full name', value: 'Ada B' }] });
    expect(svc.save({ ...b, answers: [{ label: 'Full name', value: 'Ada B' }], confirmed: 'site' })).toMatchObject({ state: 'applied', answers: 1 });
    expect(rows()).toHaveLength(1);
  });

  it('the person\'s yes and no on the job page, each with its Undo; a no is deleted once its Undo is over', () => {
    const id = addJob(PAGE);
    svc.save(send({ confirmed: null }));
    const before = all();
    svc.answer(id, 1, true);
    expect([status(id), s.jobs.detail(id).sentForms?.[0]]).toEqual(['applied', expect.objectContaining({ state: 'sent', by: 'user', moved: true })]);
    expect(() => svc.answer(id, 1, false)).toThrow('answered already');
    svc.reopen(id, 1);
    expect(all()).toBe(before);
    svc.answer(id, 1, false);
    expect([status(id), s.jobs.detail(id).sentForms]).toEqual(['ingested', undefined]);
    svc.reopen(id, 1);
    expect(all()).toBe(before);
    svc.answer(id, 1, false);
    s.time += 11 * 60_000;
    svc.save(send({ pageUrl: 'https://acme.test/none', title: 'x' }));
    expect(rows()).toEqual([]);
  });

  it('a self-ID answer, a password or a code that still came is not stored', () => {
    addJob(PAGE);
    svc.save(send({ selfId: 1, answers: [{ label: 'Gender', value: 'SECRET-A' }, { label: 'Veteran status', value: 'SECRET-B' }, { label: 'Security code', value: 'SECRET-C' }, { label: 'Password', value: 'SECRET-D' }, { label: 'City', value: 'Austin' }] }));
    expect(rows()[0].formJson).not.toContain('SECRET');
    expect(JSON.parse(rows()[0].formJson)).toMatchObject({ selfId: 3, answers: [{ label: 'City', value: 'Austin' }] });
  });

  describe('the resume', () => {
    const approve = (jobId: number | null, text: string) =>
      s.h.db.insert(resumes).values({ jobId, approvedJson: '{}', approvedText: text, approvedPdf: Buffer.from(text), approvedHash: 'x', approvedAt: new Date(s.time), updatedAt: new Date(s.time) }).run();
    const copies = () => s.h.db.select().from(sentResumes).all().filter((r) => r.sentAt).map((r) => [r.jobId, r.source, r.text]);
    let id: number;
    beforeEach(() => {
      putCareer(s.h, { enabled: true });
      id = addJob(PAGE);
      approve(null, 'GENERAL');
      approve(id, 'OWN');
      noteAttached(s.h, { id, company: 'Acme' }, resumeFor(s.h, s.home, { id, company: 'Acme' }), new Date(s.time));
    });

    it('ours, attached for this job: that copy is kept, and goes with Undo', async () => {
      const b = send({ file: { name: 'AD.pdf', ours: true, source: 'job', of: id } });
      svc.save(b);
      expect(copies()).toEqual([[id, 'job', 'OWN']]);
      await svc.undo(b.key);
      expect(copies()).toEqual([]);
    });

    it.each([['another file of the person\'s', { name: 'mine.pdf' }], ['our file for another job', { name: 'AD.pdf', ours: true as const, source: 'job' as const, of: 999 }], ['no file seen', undefined]])('%s: no resume is said to have gone out', (_, file) => {
      svc.save(send({ file }));
      expect([copies(), s.jobs.detail(id).sentForms?.[0].file]).toEqual([[], file?.name ?? null]);
    });

    it('the general one, put in before the page had a job', () => {
      svc.save(send({ file: { name: 'AD.pdf', ours: true, source: 'general' } }));
      expect(copies()).toEqual([[id, 'general', 'GENERAL']]);
    });

    it('a second application, from Finished or while in Applied, keeps its own copy', async () => {
      const file = { name: 'AD.pdf', ours: true as const, source: 'job' as const, of: id };
      svc.save(send({ file }));
      s.jobs.setStatus(id, 'done', 'user', { outcome: 'Rejected' });
      svc.save(send({ file }));
      expect(copies()).toHaveLength(2);
      const b = send({ file });
      expect(state(svc.save(b))).toBe('kept');
      expect(copies()).toHaveLength(3);
      await svc.undo(b.key);
      expect(copies()).toHaveLength(2);
    });
  });

  describe('Undo of a job added for the send', () => {
    const add = () => {
      const id = s.jobs.create(['https://acme.test/new'], false).created[0].id;
      const b = send({ pageUrl: 'https://acme.test/new' });
      svc.save(b);
      return { id, b };
    };
    it('takes the job out again', async () => {
      const { id, b } = add();
      expect(await svc.undo(b.key, id)).toEqual({ removed: true });
      expect(s.h.db.select().from(jobs).where(eq(jobs.id, id)).get()).toBeUndefined();
    });
    it('a job the person has written about stays', async () => {
      const { id, b } = add();
      s.h.db.insert(chatMessages).values({ jobId: id, role: 'user', text: 'hi', state: 'done', createdAt: new Date(s.time) } as never).run();
      expect(await svc.undo(b.key, id)).toEqual({ stage: 'To decide' });
      expect(rows()).toEqual([]);
    });
  });

  it('a link of the person\'s makes the page sure', () => {
    const id = addJob('https://acme.test/mine');
    s.h.db.insert(jobPosts).values({ jobId: id, url: PAGE, urlKey: 'job-boards.greenhouse.io/acme/jobs/123', site: 'Greenhouse', title: null, employer: false, confidence: 100, createdAt: new Date(1), linkedAt: new Date(1) }).run();
    expect(svc.save(send())).toMatchObject({ state: 'applied', job: { id } });
  });
});
