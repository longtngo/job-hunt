import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { urlKey } from '@jh/shared';
import { jobPosts, jobs, profile, skillList, skillMatches, statusEvents } from '../db/schema';
import { jobForPage } from '../fill/job-for-page';
import { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService } from '../profile/profile.service';
import { ResumesService } from '../resumes/resumes.service';
import { WordingService } from '../resumes/wording.service';
import { ReportsView } from '../skills/reports-view';
import { SkillsService } from '../skills/skills.service';
import { SkillsView } from '../skills/skills-view';
import { LIST } from '../skills/test-helpers';
import { foldKit, type JobSet, type Kit } from './folds.kit';
import { makeFixture, scoreOut, seedRun, type Fixture } from './test-helpers';

let f: Fixture;
let db: Kit['db'], at: Kit['at'], job: Kit['job'], event: Kit['event'], patch: Kit['patch'], answer: Kit['answer'], moved: Kit['moved'], passed: Kit['passed'];
beforeEach(async () => {
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  f = await makeFixture();
  ({ db, at, job, event, patch, answer, moved, passed } = foldKit(f));
  db().update(profile).set({ dupAutoOn: true, dupAutoMin: 80 }).where(eq(profile.id, 1)).run();
});
afterEach(() => { f.cleanup(); vi.restoreAllMocks(); });

const row = (id: number) => db().select().from(jobs).where(eq(jobs.id, id)).get()!;
/** The kit keys a job by its raw link; the lookups key a link as `urlKey` does. */
const keyed = () => { for (const j of db().select().from(jobs).all()) patch(j.id, { urlKey: (urlKey(j.url) as { key: string }).key }); };
const url = (id: number) => row(id).url;
const at_ = (address: string): JobSet => ({ url: address, urlKey: (urlKey(address) as { key: string }).key });
/** Another post of `jobId`, as a posts search stores it. */
const post = (jobId: number, address: string, confidence = 90) => db().insert(jobPosts)
  .values({ jobId, url: address, urlKey: (urlKey(address) as { key: string }).key, site: 'Zed', employer: false, confidence, createdAt: at(0) }).run();

describe('create', () => {
  it('answers a copy\'s link and a sure known post with the job they are posts of, the same in a dry run, and makes nothing', () => {
    const r = job(), other = job({ status: 'applied' });
    const copy = moved(r), twin = passed(r, 'duplicate');
    post(r, 'https://zed.example/r');
    post(r, 'https://zed.example/r-too');
    post(other, 'https://zed.example/at-the-line', 80);
    post(other, 'https://zed.example/on-two');
    post(twin, 'https://zed.example/on-two'); // the copy's is the newer: only its being folded leaves it out
    keyed();
    const links = [url(copy), url(twin), 'https://zed.example/r', 'https://zed.example/r-too', 'https://zed.example/r', 'https://zed.example/at-the-line', 'https://zed.example/on-two'];
    const before = db().select().from(jobs).all().length;
    const dry = f.svc.create(links, true);
    const res = f.svc.create(links, false);
    expect(res).toEqual(dry);
    expect(res.duplicates.map((d) => [d.url, d.id, d.status, d.post?.id])).toEqual([
      [url(copy), r, 'ingested', r], [url(twin), r, 'ingested', r], ['https://zed.example/r', r, 'ingested', r], ['https://zed.example/r-too', r, 'ingested', r],
      ['https://zed.example/at-the-line', other, 'applied', other], ['https://zed.example/on-two', other, 'applied', other],
    ]);
    expect(res.duplicates[0].post).toMatchObject({ title: 'Staff Engineer', company: 'Acme' });
    expect([res.repeatedInBatch, res.created, db().select().from(jobs).all().length]).toEqual([['https://zed.example/r'], [], before]);
  });

  it('a post found on a copy alone makes a job: its job would list it nowhere', () => {
    const r = job(), twin = passed(r, 'duplicate');
    post(twin, 'https://zed.example/found-on-the-copy');
    keyed();
    expect(f.svc.create(['https://zed.example/found-on-the-copy'], false).created).toHaveLength(1);
  });

  it('a known post under the line, or with Duplicates off, is a new job; so is one asked without known posts', () => {
    const r = job();
    post(r, 'https://zed.example/under', 79);
    post(r, 'https://zed.example/off');
    post(r, 'https://zed.example/anyway');
    expect(f.svc.create(['https://zed.example/under'], false).created).toHaveLength(1);
    expect(f.svc.create(['https://zed.example/anyway'], false, { posts: false }).created).toHaveLength(1);
    db().update(profile).set({ dupAutoOn: false }).where(eq(profile.id, 1)).run();
    expect(f.svc.create(['https://zed.example/off'], false).created).toHaveLength(1);
  });

  it('a post found on a copy is no known post once its job has closed, and still is one while it is open', () => {
    const gone = job({ status: 'done', outcome: 'Abandoned' }), open = job();
    const ofGone = passed(gone, 'duplicate'), ofOpen = passed(open, 'duplicate');
    db().insert(statusEvents).values({ jobId: gone, fromStatus: 'ingested', toStatus: 'done', outcome: 'Abandoned', closedJson: '{}', at: at(20) }).run();
    post(ofGone, 'https://zed.example/gone');
    post(ofOpen, 'https://zed.example/open');
    keyed();
    expect(['https://zed.example/gone', 'https://zed.example/open'].map((u) => f.svc.knownPostLabel(u))).toEqual([null, 'Acme - Staff Engineer (Inbox)']);
  });

  it('a link that is a job of its own answers itself, though a post search found it on another', () => {
    const r = job(), leftOver = moved(r, { output: '{"oops":1}' });
    post(r, url(leftOver));
    keyed();
    expect(f.svc.create([url(leftOver)], false).duplicates).toEqual([{ url: url(leftOver), id: leftOver, status: 'done' }]);
  });

  it('a copy of an archived job answers in `archived` with that job', () => {
    const r = job({ status: 'done', outcome: 'Abandoned', archivedAt: at(1) }), copy = moved(r);
    post(r, 'https://zed.example/r');
    keyed();
    const res = f.svc.create([url(copy), 'https://zed.example/r'], false);
    expect([res.duplicates, res.archived.map((a) => [a.url, a.id, a.archivedAt])]).toEqual([[], [[url(copy), r, at(1).toISOString()], ['https://zed.example/r', r, at(1).toISOString()]]]);
  });
});

describe('the other lookups', () => {
  it('a job typed by hand is told the job itself, by link, known post and role', () => {
    const r = job(), copy = moved(r, { job: { company: 'Acme', title: 'Platform Lead' } });
    post(copy, 'https://zed.example/found-on-the-copy');
    keyed();
    const typed = (o: { url?: string; title?: string }) => f.svc.createManual({ company: 'Acme', title: o.title ?? 'Something Else', url: o.url ?? '', anyway: false });
    for (const o of [{ url: url(copy) }, { url: 'https://zed.example/found-on-the-copy' }, { title: 'Platform Lead' }]) expect(typed(o)).toMatchObject({ duplicate: { id: r } });
  });

  it('a search names the job, for a role and for a post found on a copy; a role of a closed job is none', () => {
    const r = job(), copy = moved(r, { job: { title: 'Platform Lead' } });
    post(copy, 'https://zed.example/found-on-the-copy');
    const gone = job({ company: 'Globex' }), goneCopy = moved(gone, { job: { company: 'Globex', title: 'Data Lead' } });
    expect(goneCopy).toBeGreaterThan(gone);
    patch(gone, { status: 'done', outcome: 'Abandoned' });
    db().insert(statusEvents).values({ jobId: gone, fromStatus: 'ingested', toStatus: 'done', outcome: 'Abandoned', closedJson: '{}', at: at(20) }).run();
    const labels = [...f.svc.roleIndex().values()];
    expect(labels).toContain('Acme - Staff Engineer (Inbox)');
    expect(labels.filter((l) => l.includes('Platform Lead') || l.includes('Globex'))).toEqual([]);
    expect(f.svc.knownPostLabel('https://zed.example/found-on-the-copy')).toBe('Acme - Staff Engineer (Inbox)');
  });

  it('a copy\'s link is applied to when the job is, and a job is not blocked by its own copy', () => {
    const r = job({ status: 'applied' }), other = job(), copy = moved(r);
    event(r, { fromStatus: 'ingested', toStatus: 'applied', outcome: null });
    keyed();
    expect(f.svc.appliedPosting(url(copy), other)).toEqual({ other: r, pending: false });
    expect(f.svc.appliedPosting(url(copy), r)).toBeNull();
  });
});

describe('jobForPage', () => {
  const find = (pageUrl: string, frameUrl?: string) => (keyed(), jobForPage(f.handle, { pageUrl, frameUrl }));
  const gh = (board: string, id: number) => `https://boards.greenhouse.io/${board}/jobs/${id}`;

  it('a copy\'s page is its job\'s: asked first for one only the app found, filled for one you said is the same', () => {
    const r = job();
    const byApp = moved(r, { job: at_(gh('acme', 11)) }), okSame = moved(r, { job: at_(gh('acme', 12)) }), byYou = passed(r, 'duplicate', {}, at_(gh('acme', 13)));
    answer(okSame, true, r);
    expect([find(url(byApp)), find(url(okSame)), find(url(byYou))]).toEqual([{ maybe: r }, { job: r }, { job: r }]);
    // by board and id, on the page and in a frame
    const embed = (id: number) => `https://job-boards.greenhouse.io/embed/job_app?for=acme&token=${id}`;
    expect([find(embed(11)), find(embed(13)), find('https://acme.example/careers', embed(11)), find('https://acme.example/careers', embed(13))])
      .toEqual([{ maybe: r }, { job: r }, { maybe: r }, { job: r }]);
  });

  it('the original and its copy under one posting or one job number are one job; two different jobs are still none', () => {
    const r = job(at_(gh('acme', 21)));
    moved(r, { job: at_('https://job-boards.greenhouse.io/acme/jobs/21') });
    expect(find('https://job-boards.greenhouse.io/embed/job_app?for=acme&token=21')).toEqual({ job: r });
    const a = job(at_('https://acme.example/a?gh_jid=900'));
    moved(a, { job: at_('https://acme.example/b?gh_jid=900') });
    expect(find('https://acme.example/apply?gh_jid=900')).toEqual({ maybe: a });
    job(at_('https://acme.example/c?gh_jid=900'));
    expect(find('https://acme.example/apply?gh_jid=900')).toBeNull();
  });

  it('a post found on a copy is a post of its job', () => {
    const r = job(), copy = moved(r);
    post(copy, 'https://zed.example/found-on-the-copy');
    expect(find('https://zed.example/found-on-the-copy')).toEqual({ maybe: r });
  });
});

describe('counts and lists (I2)', () => {
  /** A done job with a score of an old profile, a finished match that misses Gamma and owes its decision. */
  const counted = (id: number) => {
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(8), profileVersion: 1 });
    const item = (name: string) => ({ name, need: 'required' as const, importance: 'core' as const, options: [{ skill: name, match: 'no' as const, evidence: '', listSkill: null, proven: false }], similarOk: false, quote: name });
    db().insert(skillMatches).values({ jobId: id, state: 'done', owed: 1, replyJson: JSON.stringify({ items: [item('Gamma')], mainLanguage: null, kindOfWork: null }) }).run();
  };
  const none = {} as never;

  it('leaves the folded copies out everywhere and counts one again once it is unfolded', () => {
    const r = job(), a = moved(r), b = passed(r, 'duplicate'), plain = job({ status: 'done', outcome: 'Abandoned' });
    for (const id of [a, b, plain]) counted(id);
    db().update(profile).set({ version: 2, resumeText: 'I write code.' }).where(eq(profile.id, 1)).run();
    db().insert(skillList).values({ id: 1, mode: 'off', listJson: JSON.stringify(LIST.skills) }).onConflictDoUpdate({ target: skillList.id, set: { mode: 'off', listJson: JSON.stringify(LIST.skills) } }).run();
    const pipe = { state: () => ({}), enqueue: () => undefined } as unknown as PipelineService;
    const profiles = new ProfileService(f.handle, pipe, f.home);
    const worker = new SkillsService(f.handle, pipe, none, () => f.clock.t, profiles, f.svc);
    const view = new SkillsView(f.handle, f.svc, { held: () => false } as never, pipe, () => f.clock.t);
    const reports = new ReportsView(f.handle, none, view, () => f.clock.t, none);
    const wording = new WordingService(f.handle, none as ResumesService, pipe, none, () => f.clock.t, profiles);
    const owedLeft = () => db().select().from(skillMatches).where(eq(skillMatches.owed, 1)).all().map((m) => m.jobId).sort((x, y) => x - y);
    const seen = () => ({
      stale: profiles.get().staleCount,
      missing: [...(reports as unknown as { missed(w: Set<string>): Map<string, { id: number }[]> }).missed(new Set()).get('gamma') ?? []].map((j) => j.id).sort((x, y) => x - y),
      matches: view.data().matches.done,
      wording: (wording as unknown as { matches(): { jobId: number }[] }).matches().map((m) => m.jobId).sort((x, y) => x - y),
    });
    expect(seen()).toEqual({ stale: 1, missing: [plain], matches: 1, wording: [plain] });
    expect(profiles.rescoreStale()).toEqual({ queued: 1 });
    expect(profiles.dismissAllStale().ids).toEqual([plain]);
    (worker as unknown as { sweepOwed(): void }).sweepOwed();
    expect(owedLeft()).toEqual([a, b]);
    patch(plain, { staleOk: null });

    f.svc.unfold(a);
    expect(seen()).toEqual({ stale: 2, missing: [a, plain].sort((x, y) => x - y), matches: 2, wording: [a, plain].sort((x, y) => x - y) });
    (worker as unknown as { sweepOwed(): void }).sweepOwed();
    expect(owedLeft()).toEqual([b]);
  });
});
