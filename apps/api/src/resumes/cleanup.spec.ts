import type { ResumeDoc } from '@jh/shared';
import { Logger, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { putCareer } from '../career/state';
import { openDb, type DbHandle } from '../db/db';
import { jobs, profile, resumeDrafts, resumes, sentResumes, statusEvents } from '../db/schema';
import { foldKit } from '../jobs/folds.kit';
import { foldsOf } from '../jobs/duplicates';
import { JobsService } from '../jobs/jobs.service';
import { LinksService } from '../jobs/links.service';
import type { PipelineService } from '../pipeline/pipeline.service';
import { ResumeCleaner } from './cleanup';
import { resumeFor } from './current';
import { JobResumeService } from './job-resume.service';
import { plain, rebuilt } from './kept';
import { render } from './print';
import { noteAttached } from './sent';

const DAY = 86_400_000;
const NOW = 400 * DAY;
const ago = (days: number) => new Date(NOW - days * DAY);
const contact = { fullName: 'Alex Doe', city: 'Springfield', phone: '555-0100', email: 'alex@example.com' };
const docOf = (text: string): ResumeDoc => ({ v: 1, sections: [{ title: 'SUMMARY', blocks: [{ kind: 'plain', text, runs: [{ s: text.slice(0, 3), b: true }], ids: ['s1'] }] }] });
/** An approved copy's columns, as `approve` keeps them. */
const copyOf = (text: string) => {
  const rendered = render(docOf(text), contact);
  return { docJson: JSON.stringify(docOf(text)), text: plain(rendered), draftJson: JSON.stringify({ draft: { terms: [], changes: [], missing: [], jobs: 1, removed: 0 }, ids: {}, contact: rendered.contact, gaps: [] }) };
};

describe('the clean-up and Purge now (backlog 251)', () => {
  let home: string;
  let h: DbHandle;
  let clock: number;
  let cleaner: ResumeCleaner;
  let svc: JobResumeService;
  let jobsSvc: JobsService;
  let kit: ReturnType<typeof foldKit>;
  const printOf = vi.fn();

  /** A job in `status` since `days` ago, with the event that says so. */
  const job = (days: number, status = 'done', company = 'Acme') => {
    const id = kit.job({ company, status, statusChangedAt: ago(days), ...(status === 'done' && { outcome: 'Rejected' }) });
    kit.event(id, { fromStatus: 'ingested', toStatus: status, outcome: status === 'done' ? 'Rejected' : null, at: ago(days) });
    return id;
  };
  const approve = (jobId: number | null, text = `Words of ${jobId}.`) => {
    const { docJson, text: approvedText, draftJson } = copyOf(text);
    h.db.insert(resumes).values({ jobId, approvedJson: docJson, approvedText, draftJson: jobId === null ? null : draftJson, approvedPdf: Buffer.from(`PDF ${jobId}`), approvedHash: 'x', approvedAt: ago(300), updatedAt: ago(300) }).run();
    if (jobId !== null) h.db.insert(resumeDrafts).values({ jobId, state: 'approved', updatedAt: ago(300) }).run();
  };
  const draft = (jobId: number) => h.db.insert(resumeDrafts).values({ jobId, state: 'ready', draftJson: '{"draft":"words"}', updatedAt: ago(300) }).run();
  const send = (jobId: number, source: 'job' | 'general' | 'uploaded' = 'job', sentAt: Date | null = ago(300)) =>
    h.db.insert(sentResumes).values({ jobId, source, name: 'AD-Acme-1.pdf', mimeType: 'application/pdf', file: Buffer.from(`SENT ${jobId}`), ...copyOf(`Sent for ${jobId}.`), attachedAt: ago(300), sentAt }).run();
  const own = (jobId: number) => h.db.select().from(resumes).where(eq(resumes.jobId, jobId)).get();
  const draftRow = (jobId: number) => h.db.select().from(resumeDrafts).where(eq(resumeDrafts.jobId, jobId)).get();
  const sents = (jobId: number) => h.db.select().from(sentResumes).where(eq(sentResumes.jobId, jobId)).all();
  const all = () => JSON.stringify([h.db.select().from(resumes).all(), h.db.select().from(resumeDrafts).all(), h.db.select().from(sentResumes).all()]);

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'jh-cleanup-'));
    h = await openDb(home);
    clock = NOW;
    h.db.update(profile).set({ applyJson: JSON.stringify(contact) }).where(eq(profile.id, 1)).run();
    putCareer(h, { enabled: true });
    kit = foldKit({ handle: h, clock: { t: 1 } } as never);
    jobsSvc = new JobsService(h, { state: () => ({}) } as never, () => clock);
    printOf.mockReset().mockImplementation(async (r: { text: string }) => ({ pdf: Buffer.from(`AGAIN ${r.text}`), pages: 1 }));
    svc = new JobResumeService(h, { printOf } as never, jobsSvc, {} as PipelineService, {} as never, () => clock, {} as never, () => ({ servers: [], refused: false }));
    cleaner = new ResumeCleaner(h, svc, () => clock);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    h.close();
    rmSync(home, { recursive: true, force: true });
  });

  it('takes the files of jobs Done for 90 days, and nothing else of anything', () => {
    const old = [job(90), job(200), job(91)];
    for (const id of old) { approve(id); send(id); }
    const recent = job(89.9);
    const open = ['ingested', 'applied', 'screening', 'snoozed', 'initialized'].map((s) => job(200, s));
    // Done by its column alone: nothing says since when.
    const unclear = job(200, 'applied');
    kit.patch(unclear, { status: 'done', outcome: 'Rejected' });
    // Came back after 200 days, and was finished again 10 days ago; the column still says the first time.
    const back = job(200);
    kit.event(back, { fromStatus: 'done', toStatus: 'ingested', outcome: null, at: ago(20) });
    kit.event(back, { fromStatus: 'ingested', toStatus: 'done', at: ago(10) });
    // Open again by its column alone.
    const reopened = job(200);
    kit.patch(reopened, { status: 'ingested', outcome: null });
    const kept = [recent, ...open, unclear, reopened, back];
    for (const id of kept) { approve(id); send(id); }
    // A resume whose words would not give its text again keeps its file.
    const odd = job(200);
    approve(odd);
    h.db.update(resumes).set({ approvedText: 'Other words.' }).where(eq(resumes.jobId, odd)).run();
    approve(null);
    send(old[0], 'general');
    send(old[0], 'uploaded');
    const words = (id: number) => { const { approvedPdf, fileCleanedAt, ...w } = own(id)!; return w; };
    const before = new Map([...old, ...kept, odd].map((id) => [id, words(id)]));

    expect(cleaner.cleanFiles()).toEqual([...old].sort((a, b) => a - b));
    for (const id of old) {
      expect([own(id)!.approvedPdf.length, own(id)!.fileCleanedAt]).toEqual([0, new Date(NOW)]);
      expect(sents(id).map((s) => [s.source, s.file.length > 0, !!s.fileCleanedAt, !!s.text]).slice(0, 1)).toEqual([['job', false, true, true]]);
    }
    expect(sents(old[0]).slice(1).map((s) => [s.source, s.file.toString()])).toEqual([['general', `SENT ${old[0]}`], ['uploaded', `SENT ${old[0]}`]]);
    for (const id of [...kept, odd]) expect([id, own(id)!.approvedPdf.toString(), sents(id).every((s) => s.file.length > 0)]).toEqual([id, `PDF ${id}`, true]);
    for (const [id, was] of before) expect(words(id)).toEqual(was);
    expect(h.db.select().from(resumes).all().find((r) => r.jobId === null)!.approvedPdf.toString()).toBe('PDF null');
    // The next day's run finds nothing more.
    expect(cleaner.cleanFiles()).toEqual([]);
  });

  it('the days are the setting; off does nothing; a copy listed under another job is left alone', () => {
    const at10 = job(10);
    approve(at10);
    const original = kit.job();
    const copy = kit.moved(original, { job: { statusChangedAt: ago(200) } });
    send(copy, 'job', null); // attached only: nothing of the person's own, so it stays folded
    expect(foldsOf(h).has(copy)).toBe(true);
    expect(cleaner.cleanFiles()).toEqual([]);
    expect(cleaner.setDays(10).days).toBe(10);
    putCareer(h, { enabled: false });
    expect(cleaner.cleanFiles()).toEqual([]);
    putCareer(h, { enabled: true });
    expect(cleaner.cleanFiles()).toEqual([at10]);
    expect(sents(copy)[0].file.length).toBeGreaterThan(0);
    expect(cleaner.view().purge.jobs.map((j) => j.jobId)).toEqual([at10]);
    expect(() => cleaner.setDays(0)).toThrow();
  });

  it('a job the person made another post of one (backlog 69) is left alone as a copy is, until that is undone; one with its own resume is never made one', () => {
    const enqueuer = { cancelJob: () => undefined, resumeJob: () => undefined };
    const links = new LinksService(h, new JobsService(h, enqueuer as never, () => clock), enqueuer as never, () => clock);
    const [root, same, own] = [job(1, 'ingested'), job(200), job(200)];
    for (const id of [same, own]) kit.patch(id, { outcome: 'Abandoned' }); // never applied to
    send(same, 'job', null);
    approve(own);
    const linked = links.same(same, root) as { state: string; change: number };
    expect([linked.state, foldsOf(h).get(same)?.root]).toEqual(['linked', root]);
    expect(links.same(own, root)).toMatchObject({ state: 'kept', why: 'work' });
    // A year on, its own days are long over too.
    clock += 365 * DAY;
    expect(cleaner.view().purge.jobs.map((j) => j.jobId)).toEqual([own]);
    expect(cleaner.cleanFiles()).toEqual([own]);
    cleaner.purge(cleaner.view().purge.key);
    expect(sents(same)[0].file.toString()).toBe(`SENT ${same}`);
    expect(draftRow(own)!.state).toBe('deleted');
    // Undone in time, it is the job it was: Done since 200 days.
    clock = NOW;
    links.undo(linked.change);
    expect(cleaner.cleanFiles()).toEqual([same]);
    // A page linked to a Done job changes nothing about that job.
    const done = job(100);
    approve(done);
    expect(links.link(done, 'https://jobs.example.org/posting/77', { picked: true }).state).toBe('linked');
    expect(cleaner.cleanFiles()).toEqual([done]);
  });

  it('one job that fails keeps what it had; the others are cleaned', () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const ids = [job(100), job(100), job(100), job(100)];
    for (const id of ids) { approve(id); send(id); }
    // The second table's write fails, after the first one's.
    h.sqlite.exec(`create trigger no before update on sent_resumes when old.job_id = ${ids[1]} begin select raise(abort, 'disk'); end`);
    expect(cleaner.cleanFiles()).toEqual([ids[0], ids[2], ids[3]]);
    expect([own(ids[1])!.approvedPdf.toString(), own(ids[1])!.fileCleanedAt]).toEqual([`PDF ${ids[1]}`, null]);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ event: 'resume-files-not-cleaned', jobId: ids[1] }));
  });

  it('runs at start and once a day, and stops with the app', () => {
    vi.useFakeTimers();
    try {
      const runs = vi.spyOn(cleaner, 'cleanFiles');
      cleaner.onApplicationBootstrap();
      expect(runs).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(2 * DAY);
      expect(runs).toHaveBeenCalledTimes(3);
      cleaner.onModuleDestroy();
      vi.advanceTimersByTime(2 * DAY);
      expect(runs).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });

  it('a cleaned file comes back from the words: for a download, for Word, and for a form, which keeps it', async () => {
    const id = job(100);
    approve(id);
    send(id);
    expect((await svc.pdf(id, 'approved')).bytes.toString()).toBe(`PDF ${id}`);
    cleaner.cleanFiles();
    expect(resumeFor(h, home, { id, company: 'Acme' })).toMatchObject({ file: null, source: 'job', text: own(id)!.approvedText });
    const again = (r: { bytes: Buffer }) => r.bytes.toString();
    expect(again(await svc.pdf(id, 'approved'))).toContain(`Words of ${id}.`);
    expect(again(await svc.sentFile(id, sents(id)[0].id))).toContain(`Sent for ${id}.`);
    expect(own(id)!.approvedPdf.length).toBe(0); // a download stores nothing
    expect(await svc.pdf(id, 'approved', 'word')).toMatchObject({ name: `AD-Acme-${id}.docx` });
    printOf.mockRejectedValueOnce(new Error('no Chrome'));
    await svc.withFile(id);
    expect(own(id)!.fileCleanedAt).not.toBeNull();
    // Approved anew while it was printed: the old print is not put in its place.
    printOf.mockImplementationOnce(async () => {
      h.db.update(resumes).set({ approvedPdf: Buffer.from('NEW'), fileCleanedAt: null, updatedAt: ago(1) }).where(eq(resumes.jobId, id)).run();
      return { pdf: Buffer.from('OLD'), pages: 1 };
    });
    await svc.withFile(id);
    expect(own(id)!.approvedPdf.toString()).toBe('NEW');
    cleaner.cleanFiles();
    await svc.withFile(id);
    expect([own(id)!.fileCleanedAt, resumeFor(h, home, { id, company: 'Acme' }).file!.buffer.toString()]).toEqual([null, expect.stringContaining(`Words of ${id}.`)]);
  });

  it('"I applied" on a job whose file was cleaned keeps its words as sent, and that file can be made', async () => {
    const id = job(100);
    approve(id);
    cleaner.cleanFiles();
    noteAttached(h, { id, company: 'Acme' }, resumeFor(h, home, { id, company: 'Acme' }), ago(0));
    jobsSvc.setStatus(id, 'ingested', 'user');
    jobsSvc.setStatus(id, 'applied', 'user');
    const sent = sents(id).find((s) => s.sentAt)!;
    expect([sent.source, sent.file.length, !!sent.fileCleanedAt, sent.text]).toEqual(['job', 0, true, own(id)!.approvedText]);
    expect((await svc.sentFile(id, sent.id)).bytes.toString()).toContain(`Words of ${id}.`);
  });

  it("Undo's old file goes too, and its words come back with Undo", async () => {
    const id = job(100);
    approve(id);
    const { approvedPdf, ...row } = own(id)!;
    h.db.update(resumeDrafts).set({ undoPdf: approvedPdf, undoJson: JSON.stringify({ was: 'approve', at: row.approvedAt.getTime(), row }) }).where(eq(resumeDrafts.jobId, id)).run();
    h.db.update(resumes).set(((c) => ({ approvedJson: c.docJson, approvedText: c.text, draftJson: c.draftJson }))(copyOf('Newer words.'))).where(eq(resumes.jobId, id)).run();
    cleaner.cleanFiles();
    expect(draftRow(id)!.undoPdf).toBeNull();
    vi.spyOn(svc, 'get').mockResolvedValue({} as never); // the view needs a career record
    await svc.undo(id, { was: 'approve', at: row.approvedAt.getTime() });
    expect([own(id)!.approvedText, !!own(id)!.fileCleanedAt]).toEqual([row.approvedText, true]);
  });

  describe('Purge now', () => {
    /** Done: approved, a draft, sent, and a flagged copy that is a job of its own by its resume. Not: open ones, the general one. */
    const seed = () => {
      const original = kit.job({ company: 'Globex' });
      const flagged = kit.moved(original, { job: { company: 'Initech', statusChangedAt: ago(1) } });
      const gone = [job(1, 'done', 'Hooli'), job(400, 'done', 'Umbrella'), job(5, 'done', 'Quietloom'), flagged].sort((a, b) => a - b);
      const [a, b, c] = gone.filter((id) => id !== flagged);
      approve(a);
      draft(b);
      approve(c);
      send(c);
      send(c, 'general');
      approve(flagged);
      const open = [job(1, 'applied'), job(400, 'ingested')];
      approve(open[0]);
      send(open[0]);
      draft(open[1]);
      approve(null);
      return { gone, sent: c, flagged, open };
    };

    it('lists the resumes of Done jobs with the sent ones marked, and deletes those with their text', () => {
      const { gone, sent, flagged, open } = seed();
      const { purge } = cleaner.view();
      expect(purge.jobs.map((j) => [j.jobId, j.sent])).toEqual(gone.map((id) => [id, id === sent]));
      expect(purge.jobs.find((j) => j.sent)).toMatchObject({ company: 'Quietloom', title: 'Staff Engineer' });
      expect(cleaner.purge(purge.key).purge.jobs).toEqual([]);
      for (const id of gone) expect([own(id), draftRow(id)]).toEqual([undefined, expect.objectContaining({ state: 'deleted', draftJson: null, undoJson: null, undoPdf: null })]);
      expect(sents(sent).map((s) => s.source)).toEqual(['general']);
      expect([own(open[0])!.approvedText, sents(open[0]).length, draftRow(open[1])!.draftJson]).toEqual([expect.stringContaining('Words of'), 1, '{"draft":"words"}']);
      expect(h.db.select().from(resumes).all().some((r) => r.jobId === null)).toBe(true);
      // The job it kept as one of its own stays in sight.
      expect(foldsOf(h).has(flagged)).toBe(false);
    });

    it('a list that is not the one shown deletes nothing; of two at once the second is refused', async () => {
      const { open } = seed();
      const { key } = cleaner.view().purge;
      kit.patch(open[0], { status: 'done', outcome: 'Rejected' });
      kit.event(open[0], { fromStatus: 'applied', toStatus: 'done', at: ago(0) });
      const was = all();
      expect(() => cleaner.purge(key)).toThrow('The list changed. Look again.');
      expect(all()).toBe(was);
      const now = cleaner.view().purge.key;
      const both = await Promise.allSettled([1, 2].map(async () => cleaner.purge(now)));
      expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    });

    it('a failure halfway deletes nothing', () => {
      const { gone } = seed();
      const was = all();
      h.sqlite.exec(`create trigger no before insert on resume_drafts when new.job_id = ${gone.at(-1)} begin select raise(abort, 'disk'); end`);
      expect(() => cleaner.purge(cleaner.view().purge.key)).toThrow('disk');
      expect(all()).toBe(was);
    });

    it('off is a 404', () => {
      putCareer(h, { enabled: false });
      for (const press of [() => cleaner.view(), () => cleaner.setDays(5), () => cleaner.purge('x')]) expect(press).toThrow(NotFoundException);
    });
  });

  it('Delete on a sent one takes its text, only when the caller was shown a sent one', async () => {
    const [id, other] = [job(1, 'applied'), job(1, 'applied')];
    for (const j of [id, other]) { approve(j); send(j); }
    vi.spyOn(svc, 'get').mockResolvedValue({} as never);
    await expect(svc.delete(id)).rejects.toThrow('This resume was sent, so it cannot be changed.');
    await svc.delete(id, true);
    expect([own(id), sents(id), draftRow(id)!.state]).toEqual([undefined, [], 'deleted']);
    expect([!!own(other), sents(other).length]).toEqual([true, 1]);
    await expect(svc.delete(id, true)).rejects.toThrow('It changed');
  });

  it.each([['phone and email', {}], ['no phone', { phone: null }], ['no email', { email: null }], ['neither, and no city', { phone: null, email: null, city: null }]])('kept words make the same page again: %s', (_n, without) => {
    const c = { ...contact, ...without };
    const page = render(docOf('Some words.'), c);
    const sheet = JSON.parse(copyOf('Some words.').draftJson);
    expect(rebuilt(JSON.stringify(docOf('Some words.')), JSON.stringify({ ...sheet, contact: page.contact }), plain(page))!.rendered.hash).toBe(page.hash);
  });
});
