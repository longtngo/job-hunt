import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { urlKey, type LinkResult } from '@jh/shared';
import { ActivityService } from '../activity/activity.service';
import { chatMessages, duplicateAnswers, jobPosts, jobs, linkChanges, profile, ratingEvents, resumes, runs, statusEvents } from '../db/schema';
import { jobForPage } from '../fill/job-for-page';
import { commentJobs } from '../learning/state';
import { foldsOf, waitingCopies } from './duplicates';
import { foldKit, type Kit } from './folds.kit';
import { storePosts, sureKnownPost } from './job-posts';
import { LinksService } from './links.service';
import { makeFixture, seedRun, type Fixture } from './test-helpers';

let f: Fixture, links: LinksService;
let db: Kit['db'], at: Kit['at'], job: Kit['job'], event: Kit['event'], patch: Kit['patch'], matchRun: Kit['matchRun'], moved: Kit['moved'], passed: Kit['passed'];
beforeEach(async () => {
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  f = await makeFixture();
  ({ db, at, job, event, patch, matchRun, moved, passed } = foldKit(f));
  links = new LinksService(f.handle, f.svc, f.enq, () => f.clock.t);
});
afterEach(() => { f.cleanup(); vi.restoreAllMocks(); });

const ID = '11111111-2222-4333-8444-555555555555', OTHER_ID = '22222222-2222-4333-8444-555555555555';
const PAGE = `https://jobs.ashbyhq.com/acme/${ID}`;
const keyOf = (url: string) => (urlKey(url) as { key: string }).key;
const row = (id: number) => db().select().from(jobs).where(eq(jobs.id, id)).get()!;
const folds = () => foldsOf(f.handle);
const page = (pageUrl: string, frameUrl?: string) => jobForPage(f.handle, { pageUrl, frameUrl });
const own = (url: string) => ({ url, urlKey: keyOf(url) });
const found = (jobId: number, url: string, set: Partial<typeof jobPosts.$inferInsert> = {}) => db().insert(jobPosts)
  .values({ jobId, url, urlKey: keyOf(url), site: 'Zed', title: null, employer: false, confidence: 90, createdAt: at(0), ...set }).returning({ id: jobPosts.id }).get().id;
/** Every table, the change rows and the run rows aside: a cut run is not run again in place. */
const snapshot = () => Object.fromEntries((f.handle.sqlite.prepare("select name from sqlite_master where type = 'table' and name not in ('link_changes', 'runs', 'sqlite_sequence') order by name").all() as { name: string }[])
  .map((t) => [t.name, f.handle.sqlite.prepare(`select * from "${t.name}"`).all()]));
const change = (r: LinkResult) => { if (r.state !== 'linked') throw new Error(JSON.stringify(r)); return r.change; };

describe('a page linked to a job', () => {
  it('is that job for the form, from every address of the posting, and the job lists it', () => {
    const a = job({ status: 'applied' });
    expect(page(PAGE)).toBeNull();
    const r = links.link(a, `${PAGE}/application?utm_source=x`, { picked: true });
    expect(r).toMatchObject({ state: 'linked', site: 'Ashby', into: { id: a } });
    for (const p of [PAGE, `${PAGE}/application`]) expect(page(p)).toEqual({ job: a, other: true });
    expect(page('https://acme.example/careers', PAGE)).toEqual({ job: a, other: true });
    expect(f.svc.detail(a).otherPosts!.items).toMatchObject([{ url: PAGE, site: 'Ashby', employer: true }]);
    links.undo(change(r));
    expect([page(PAGE), db().select().from(jobPosts).all()]).toEqual([null, []]);
  });

  it('counts where a found one does not: a closed owner, another posting on its board, Duplicates off', () => {
    const closed = job({ status: 'done', outcome: 'Abandoned', ...own(`https://jobs.ashbyhq.com/acme/${OTHER_ID}`) });
    event(closed, { fromStatus: 'ingested', closedJson: '{}' });
    db().update(profile).set({ dupAutoOn: false }).run();
    found(closed, PAGE);
    expect([page(PAGE), sureKnownPost(db(), keyOf(PAGE), PAGE)]).toEqual([null, null]);
    links.link(closed, PAGE, { picked: true });
    expect([page(PAGE), sureKnownPost(db(), keyOf(PAGE), PAGE)]).toEqual([{ job: closed, other: true }, closed]);
    expect(f.svc.create([PAGE], false)).toMatchObject({ created: [], duplicates: [{ id: closed }] });
  });

  it('wins over a question about another job, and leaves one job with the link', () => {
    const a = job(), b = job();
    found(a, PAGE);
    expect(page(PAGE)).toEqual({ maybe: a, other: true });
    const before = snapshot();
    const r = links.link(b, PAGE, { picked: true });
    expect(r).toMatchObject({ state: 'linked', from: { id: a } });
    expect(page(PAGE)).toEqual({ job: b, other: true });
    expect(links.link(a, PAGE, { picked: true })).toMatchObject({ from: { id: b } });
    expect(db().select().from(jobPosts).all().filter((p) => !p.removedAt).map((p) => p.jobId)).toEqual([a]);
    // the newer change stands on these rows
    expect(() => links.undo(change(r))).toThrow("can't be undone");
    links.undo(change(r) + 1);
    links.undo(change(r));
    expect(snapshot()).toEqual(before);
  });

  it('a posts search leaves it as it is, and × with its Undo takes it off and puts it back', () => {
    const a = job();
    links.link(a, PAGE, { picked: true });
    storePosts(db(), a, [{ url: 'https://evil.example/', urlKey: keyOf(PAGE), site: 'Evil', title: 'x', employer: false, confidence: 50 }], at(9));
    expect(db().select().from(jobPosts).all()).toMatchObject([{ url: PAGE, confidence: 100, linkedAt: at(0) }]);
    f.svc.setPostRemoved(a, keyOf(PAGE), true);
    expect(page(PAGE)).toBeNull();
    f.svc.setPostRemoved(a, keyOf(PAGE), false);
    expect(page(PAGE)).toEqual({ job: a, other: true });
  });

  it('an Undo is refused once its time is over, and the row goes', () => {
    const a = job();
    const c = change(links.link(a, PAGE, { picked: true }));
    f.clock.t += 10 * 60_000 + 1;
    expect(() => links.undo(c)).toThrow('Too late');
    links.link(a, 'https://zed.example/2', { picked: true });
    expect(db().select().from(linkChanges).all().map((x) => x.id)).toEqual([c + 1]);
  });
});

describe('a link that could stand on two jobs', () => {
  const two = () => ({ a: job(), b: job() });
  const put = (id: number) => links.link(id, PAGE, { picked: true });
  const live = () => db().select().from(jobPosts).all().filter((p) => !p.removedAt).map((p) => p.jobId);

  it('a form in the page of one job goes where the person linked it', () => {
    const { a: x, b: y } = two();
    const c = passed(x, 'duplicate', {}, own('https://acme.example/careers/1'));
    expect(page(row(c).url, PAGE)).toEqual({ job: x, other: true });
    links.link(y, PAGE, { picked: true });
    expect(page(row(c).url, PAGE)).toEqual({ job: y, other: true });
  });

  it('the Undo of an × is refused once the link went to another job', () => {
    const { a, b } = two();
    put(a);
    f.svc.setPostRemoved(a, keyOf(PAGE), true);
    put(b);
    expect(() => f.svc.setPostRemoved(a, keyOf(PAGE), false)).toThrow('another job');
    expect([live(), page(PAGE)]).toEqual([[b], { job: b, other: true }]);
  });

  it('so is the Undo of an Unlink, which then writes nothing', () => {
    const { a, b } = two();
    put(a);
    const off = links.unlink([PAGE]).change;
    put(b);
    const before = snapshot();
    expect(() => links.undo(off)).toThrow("can't be undone");
    expect(snapshot()).toEqual(before);
  });

  it('the Undo of an × brings back only what that × took off, not a row that went with a move', () => {
    const { a, b } = two();
    put(a);
    put(b);
    change(links.same(a, b));
    f.clock.t += 1000;
    f.svc.setPostRemoved(b, keyOf(PAGE), true);
    f.svc.setPostRemoved(b, keyOf(PAGE), false);
    f.svc.setPostRemoved(b, keyOf(PAGE), false); // pressed twice
    expect(live()).toEqual([b]);
  });

  it('an × leaves a row alone that an answer took off a copy', () => {
    const { a, b } = two();
    put(b);
    db().update(jobPosts).set({ removedAt: at(3), removedBy: 'answer' }).run();
    change(links.same(b, a));
    put(a);
    f.svc.setPostRemoved(a, keyOf(PAGE), true);
    expect(db().select().from(jobPosts).all().map((p) => [p.jobId, p.removedBy])).toEqual([[b, 'answer'], [a, 'person']]);
  });

  it('with two standing all the same, the newer word counts', () => {
    const { a, b } = two();
    put(a);
    f.clock.t += 1000;
    put(b);
    db().update(jobPosts).set({ removedAt: null, removedBy: null }).run();
    expect(page(PAGE)).toEqual({ job: b, other: true });
  });
});

describe('a link pasted on a job', () => {
  it('says what it is and writes nothing until that job is named', () => {
    const a = job(own('https://zed.example/own')), b = job(), c = job(own('https://zed.example/c'));
    const folded = passed(b, 'duplicate', {}, own('https://zed.example/folded'));
    found(b, 'https://zed.example/b');
    found(a, 'https://zed.example/a');
    const before = snapshot();
    const ask = (url: string, confirm?: number) => links.link(a, url, { confirm });
    expect(ask('https://zed.example/a')).toEqual({ state: 'here', urlKey: keyOf('https://zed.example/a') });
    expect(ask(row(a).url)).toEqual({ state: 'here', urlKey: row(a).urlKey });
    expect(ask('https://zed.example/b')).toMatchObject({ state: 'post', job: { id: b } });
    expect(ask('https://zed.example/folded')).toMatchObject({ state: 'post', job: { id: b } });
    expect(ask('https://zed.example/c')).toMatchObject({ state: 'job', job: { id: c } });
    expect(ask('https://zed.example/b', c)).toMatchObject({ state: 'post' });
    expect(ask('https://zed.example/c', b)).toMatchObject({ state: 'job' });
    expect(() => ask('not a link')).toThrow();
    expect(snapshot()).toEqual(before);
    expect(ask('https://zed.example/folded', b)).toMatchObject({ state: 'linked', from: { id: b }, into: { id: a } });
    expect(ask('https://zed.example/c', c)).toMatchObject({ state: 'linked', site: 'zed.example' });
    expect([...folds()].map(([id, x]) => [id, x.root]).sort()).toEqual([[c, a], [folded, a]].sort());
  });
});

describe('Same job', () => {
  const starts: [string, () => number][] = [
    ['being read', () => job({ status: 'initialized', read: false })],
    ['in To decide', () => job({ followUpOn: '2027-02-01', followUpReason: 'call' })],
    ['snoozed', () => job({ status: 'snoozed', snoozeUntil: at(99) })],
    ['passed', () => { const id = job({ status: 'done', outcome: 'Abandoned' }); event(id, { fromStatus: 'ingested', undoJson: '{}', note: 'too far' }); return id; }],
    ['filtered by its score', () => { const id = job({ status: 'done', outcome: 'Abandoned' }); event(id, { fromStatus: 'ingested', dismissScore: 2, dismissBelow: 5 }); return id; }],
    ['closed', () => { const id = job({ status: 'done', outcome: 'Abandoned' }); event(id, { fromStatus: 'ingested', closedJson: '{}' }); return id; }],
    ['a copy of another job', () => moved(job())],
    ['archived', () => job({ archivedAt: at(1) })],
    ['applied anyway', () => job({ applyAgainAt: at(1), duplicateOf: job() })],
  ];
  it.each(starts)('a job %s becomes another post, and Undo puts every table back', (_n, make) => {
    const a = job(), id = make();
    const before = snapshot();
    const r = links.same(id, a);
    expect(folds().get(id)).toMatchObject({ root: a, by: 'person', said: true });
    expect(f.svc.list().jobs.map((j) => j.id)).not.toContain(id);
    expect(f.svc.detail(a).otherPosts!.items.map((i) => i.folded?.jobId)).toContain(id);
    links.undo(change(r));
    expect(snapshot()).toEqual(before);
  });

  it.each([
    ['applied', () => { const id = job({ status: 'applied' }); event(id, { fromStatus: 'ingested', toStatus: 'applied', outcome: null }); return id; }],
    ['applied', () => { const id = job({ status: 'done', outcome: 'Rejected' }); event(id, { fromStatus: 'applied', outcome: 'Rejected' }); return id; }],
    ['hand', () => job({ byHand: true })],
    ['work', () => job({ notes: 'call Ann' })],
    ['work', () => { const id = job(); db().insert(chatMessages).values({ jobId: id, role: 'user', text: 'x', createdAt: at(1) }).run(); return id; }],
    ['work', () => { const id = job(); db().insert(ratingEvents).values({ jobId: id, kind: 'score', by: 'user', criterion: 'pay', value: 3, at: at(1) }).run(); return id; }],
    ['work', () => { const id = job(); db().insert(resumes).values({ jobId: id, approvedJson: '{}', approvedText: '', approvedPdf: Buffer.from('x'), approvedHash: 'h', approvedAt: at(1), updatedAt: at(1) }).run(); return id; }],
  ])('%s: the job stays, nothing is written, and the other way round is offered when it can be', (why, make) => {
    const a = job(), id = make(), busy = job({ notes: 'mine' });
    const before = snapshot();
    expect(links.same(id, a)).toMatchObject({ state: 'kept', why, reverse: true, job: { id } });
    expect(links.same(id, busy)).toMatchObject({ state: 'kept', reverse: false });
    expect(snapshot()).toEqual(before);
    expect(links.same(a, id)).toMatchObject({ state: 'linked', into: { id } });
  });

  it('a copy waiting for its answer is not one to add to', () => {
    const waits = job({ status: 'initialized', duplicateOf: job() });
    expect(links.same(job(), waits)).toMatchObject({ state: 'kept', why: 'waiting', reverse: false });
  });

  it('the job picked never goes, also when it was a copy of this one, or either was said to differ', () => {
    const id = job();
    const a = moved(id);
    patch(a, { notDuplicates: [id, 77] });
    patch(id, { notDuplicateOf: a });
    const before = snapshot();
    const r = links.same(id, a);
    expect([...folds().keys()]).toEqual([id]);
    expect([row(a).duplicateOf, row(a).notDuplicates]).toEqual([null, [77]]);
    links.undo(change(r));
    expect(snapshot()).toEqual(before);
  });

  it('its own copies and links come along, and go back', () => {
    const a = job(), id = job(), copy = passed(id, 'duplicate');
    links.link(id, PAGE, { picked: true });
    const r = links.same(id, a);
    expect([folds().get(copy)?.root, page(PAGE)]).toEqual([a, { job: a, other: true }]);
    expect(f.svc.detail(a).otherPosts!.items.map((i) => i.url).sort()).toEqual([row(id).url, row(copy).url, PAGE].sort());
    f.svc.setPostRemoved(a, keyOf(PAGE), true); // listed there, so taken off there
    expect(page(PAGE)).toBeNull();
    f.svc.setPostRemoved(a, keyOf(PAGE), false);
    links.undo(change(r));
    expect([folds().get(copy)?.root, page(PAGE)]).toEqual([id, { job: id, other: true }]);
  });

  it('teaches the check, writes no pass, and cuts the runs only Undo starts again', () => {
    const a = job(), id = job({ status: 'initialized' });
    const run = matchRun(id, { copyOf: null, checked: [a], failed: false, looks: [{ id: a, exact: false, via: 'ai', verdict: 'different' }] });
    seedRun(f, { jobId: id, kind: 'screen', state: 'queued' });
    const r = links.same(id, a);
    expect(db().select().from(duplicateAnswers).all()).toMatchObject([{ jobId: id, runId: run, otherId: a, same: true }]);
    expect([f.cancelled, f.resumed, db().select().from(ratingEvents).all()]).toEqual([[id], [], []]);
    links.undo(change(r));
    expect([f.resumed, db().select().from(duplicateAnswers).all()]).toEqual([[id], []]);
    // moved on to another: the first one was not the same
    const b = job();
    links.same(id, a);
    db().update(runs).set({ outputJson: JSON.stringify({ copyOf: null, checked: [a, b], failed: false, looks: [a, b].map((x) => ({ id: x, exact: false, via: 'ai', verdict: 'different' })) }) }).where(eq(runs.id, run)).run();
    const on = links.same(id, b);
    expect(db().select().from(duplicateAnswers).all().slice(1)).toMatchObject([{ otherId: b, same: true }, { otherId: a, same: false }]);
    expect(() => f.svc.setMoveNote(id, db().select().from(statusEvents).where(eq(statusEvents.jobId, id)).all().at(-1)!.id, 'x')).toThrow('has moved');
    links.undo(change(on));
    f.cancelled.length = f.resumed.length = 0;
    const idle = job();
    links.undo(change(links.same(idle, a)));
    expect([f.cancelled, f.resumed]).toEqual([[], []]);
  });

  it('a pass keeps teaching, the Activity list names the act, and other copies still return when the post closes', () => {
    const a = job(), id = job({ status: 'done', outcome: 'Abandoned' }), other = moved(a);
    event(id, { fromStatus: 'ingested', undoJson: '{}', note: 'too far' });
    expect(commentJobs(f.handle)).toHaveLength(1);
    links.same(id, a);
    expect(commentJobs(f.handle)).toMatchObject([{ jobId: id, note: 'too far' }]);
    expect(new ActivityService(f.handle, () => f.clock.t).list().events.filter((e) => e.jobId === id).map((e) => e.text)).toContain('Same job as another');
    patch(a, { status: 'done', outcome: 'Abandoned' });
    event(a, { fromStatus: 'ingested', closedJson: '{}' });
    expect(waitingCopies(db())).toEqual([{ id: other, of: a }]);
  });

  it('Undo is refused, and writes nothing, once the job was taken out again; "Different job" and its Undo work on it', () => {
    const a = job(), id = job();
    const r = links.same(id, a);
    const folded = snapshot();
    const { eventId } = f.svc.unfold(id);
    const out = snapshot();
    expect(() => links.undo(change(r))).toThrow("can't be undone");
    expect(snapshot()).toEqual(out);
    f.svc.undoUnfold(id, eventId);
    expect(snapshot()).toEqual(folded);
  });
});

describe('Unlink', () => {
  it('takes the page off its job, a stored link or a job of its own, with Undo', () => {
    const a = job(), id = job(own(PAGE));
    links.same(id, a);
    links.link(a, 'https://zed.example/x', { picked: true });
    for (const url of [PAGE, 'https://zed.example/x']) {
      const before = snapshot();
      const { change: c } = links.unlink([url]);
      expect(page(url)).toEqual(url === PAGE ? { job: id } : null);
      links.undo(c);
      expect(snapshot()).toEqual(before);
    }
    expect(() => links.unlink(['https://zed.example/none'])).toThrow('not on a job');
  });
});

it('random links, moves, same jobs and unlinks on several jobs, undone newest first, leave every table as it was', () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 15; round++) {
    const all = [job(), job({ status: 'applied', notes: 'n' }), job({ status: 'snoozed', snoozeUntil: at(50) }), moved(1), passed(1, 'duplicate'), job({ byHand: true }), job({ status: 'done', outcome: 'Abandoned' })];
    found(all[0], `https://zed.example/${round}-0`);
    const before = snapshot();
    const done: number[] = [];
    for (let i = 0; i < 12; i++) {
      const [x, y] = [all[rnd(all.length)], all[rnd(all.length)]];
      const url = rnd(3) ? `https://zed.example/${round}-${rnd(3)}` : row(y).url;
      const act = [() => links.link(x, url, { picked: true }), () => links.same(x, y), () => links.unlink([url])][rnd(3)];
      const was = snapshot();
      try {
        const r = act() as LinkResult;
        if ('change' in r) done.push(r.change); else expect(snapshot()).toEqual(was);
      } catch (e) {
        if ((e as { status?: number }).status === undefined) throw e;
        expect(snapshot()).toEqual(was);
      }
      // nobody is lost: every job is listed, or is a post of one that is
      const listed = new Set(f.svc.list().jobs.map((j) => j.id));
      for (const id of all) expect(listed.has(folds().get(id)?.root ?? id) || row(id).status === 'done').toBe(true);
    }
    expect(done.length).toBeGreaterThan(0);
    for (const c of done.reverse()) links.undo(c);
    expect(snapshot()).toEqual(before);
  }
}, 20_000); // about 2 s alone, over 4 s beside the whole suite
