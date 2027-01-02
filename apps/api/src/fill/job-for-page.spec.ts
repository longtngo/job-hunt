import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { urlKey } from '@jh/shared';
import { eq } from 'drizzle-orm';
import { openDb, type DbHandle } from '../db/db';
import { jobPosts, jobs, runs, statusEvents } from '../db/schema';
import { jobForPage } from './job-for-page';

const U = '0b6c9a1e-1111-4222-8333-944455556666';
let home: string;
let h: DbHandle;
beforeEach(async () => { home = mkdtempSync(join(tmpdir(), 'jh-fill-')); h = await openDb(home); });
afterEach(() => { h.close(); rmSync(home, { recursive: true, force: true }); });

let n = 0;
const add = (url: string) => {
  const k = url ? urlKey(url) : { key: `#hand:${n++}`, canonicalUrl: '' };
  if ('invalid' in k) throw new Error(url);
  return h.db.insert(jobs).values({ url: k.canonicalUrl, urlKey: k.key, status: 'ingested', statusChangedAt: new Date(), createdAt: new Date() }).returning({ id: jobs.id }).get().id;
};
const find = (pageUrl: string, frameUrl?: string) => jobForPage(h, { pageUrl, frameUrl });
/** Another post of `jobId`, as a posts search stores it. */
const post = (jobId: number, url: string, removed = false) => {
  const k = urlKey(url);
  if ('invalid' in k) throw new Error(url);
  h.db.insert(jobPosts).values({ jobId, url: k.canonicalUrl, urlKey: k.key, site: 'x', confidence: 80, createdAt: new Date(), ...(removed && { removedAt: new Date(), removedBy: 'person' as const }) }).run();
};
const frame = 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=4455';

describe('jobForPage with a frame', () => {
  it('finds the stored job by the frame\'s board and id, over the page\'s own job', () => {
    add('https://acme.test/careers/x');
    add('https://job-boards.greenhouse.io/other/jobs/4455');
    add(`https://jobs.lever.co/acme/${U}`);
    const id = add('https://boards.greenhouse.io/Acme/jobs/4455');
    expect(find('https://acme.test/careers/x', frame)).toEqual({ job: id });
  });
  it('the vendor is part of the match', () => {
    add(`https://jobs.lever.co/acme/${U}`);
    expect(find('https://acme.test/a', `https://jobs.ashbyhq.com/acme/${U}?embed=js`)).toBeNull();
  });
  it('the board is part of the match', () => {
    add('https://job-boards.greenhouse.io/other/jobs/4455');
    expect(find('https://acme.test/a', frame)).toBeNull();
  });
  it('the newest of two links to one posting', () => {
    add('https://boards.greenhouse.io/acme/jobs/4455');
    const b = add('https://job-boards.greenhouse.io/acme/jobs/4455');
    expect(find('https://acme.test/a', frame)).toEqual({ job: b });
  });
  it('on a miss only a job stored under exactly this page\'s key', () => {
    const id = add('https://acme.test/careers/x');
    expect(find('https://www.acme.test/careers/x/?utm_source=a', frame)).toEqual({ job: id });
  });
  it('on a miss nothing else: not gh_jid on the same site or under a vendor link, not the page\'s own posting', () => {
    add('https://acme.test/careers?gh_jid=999');
    add('https://job-boards.greenhouse.io/acme/jobs/999');
    expect(find('https://acme.test/apply?gh_jid=999', frame)).toBeNull();
    expect(find('https://boards.greenhouse.io/acme/jobs/999/?x=1', frame)).toBeNull();
  });
  it('a frame with no readable posting gets the same narrow rule', () => {
    add('https://job-boards.greenhouse.io/acme/jobs/999');
    expect(find('https://acme.test/apply?gh_jid=999', 'https://evil.test/f')).toBeNull();
    expect(find('https://acme.test/apply?gh_jid=999', '')).toBeNull();
    // A board page has no id: it must not match a stored board page as "the same posting".
    add('https://job-boards.greenhouse.io/acme');
    expect(find('https://acme.test/a', 'https://job-boards.greenhouse.io/acme')).toBeNull();
  });
});

describe('jobForPage without a frame', () => {
  it('the page\'s own key, over gh_jid', () => {
    add('https://acme.test/other?gh_jid=4455');
    const id = add('https://acme.test/apply?gh_jid=4455&x=1');
    expect(find('https://acme.test/apply?x=1&gh_jid=4455')).toEqual({ job: id });
  });
  it('the page\'s own posting; a page with no id matches no board link', () => {
    add('https://job-boards.greenhouse.io/acme?a=1');
    const id = add(`https://jobs.lever.co/acme/${U}`);
    expect(find(`https://jobs.lever.co/ACME/${U}/apply`)).toEqual({ job: id });
    expect(find('https://job-boards.greenhouse.io/acme')).toBeNull();
  });
  it('gh_jid against stored links on the same site, www aside; before any vendor link', () => {
    add('https://job-boards.greenhouse.io/acme/jobs/4455');
    add('https://acme.test/careers?gh_jid=1');
    add('https://other.test/careers?gh_jid=4455');
    const id = add('https://www.acme.test/careers?gh_jid=4455');
    expect(find('https://acme.test/apply?gh_jid=4455')).toEqual({ maybe: id });
    expect(find('http://www.acme.test/apply?gh_jid=4455')).toEqual({ maybe: id });
  });
  it('ashby_jid on the same site; the two parameters are not mixed', () => {
    const id = add(`https://acme.test/careers?ashby_jid=${U.toUpperCase()}`);
    add('https://acme.test/careers?gh_jid=77');
    expect(find(`https://acme.test/apply?ashby_jid=${U}`)).toEqual({ maybe: id });
    expect(find('https://acme.test/apply?gh_jid=78')).toBeNull();
  });
  it('two same-site links with the id: none of them; the one vendor link is asked about, else null', () => {
    add('https://acme.test/a?gh_jid=4455');
    add('https://acme.test/b?gh_jid=4455');
    expect(find('https://acme.test/apply?gh_jid=4455')).toBeNull();
    const id = add('https://job-boards.greenhouse.io/acme/jobs/4455');
    expect(find('https://acme.test/apply?gh_jid=4455')).toEqual({ maybe: id });
  });
  // A host many companies share says nothing about the company: a job number alone is only ever a question.
  it.each([
    ['greenhouse', 'https://boards.greenhouse.io/acme/jobs/4455?gh_jid=4455', 'https://boards.greenhouse.io/evil/jobs/1?gh_jid=4455'],
    ['greenhouse board page', 'https://boards.greenhouse.io/acme/jobs/4455?gh_jid=4455', 'https://boards.greenhouse.io/evil?gh_jid=4455'],
    ['greenhouse embed', 'https://boards.greenhouse.io/acme/jobs/4455?gh_jid=4455', 'https://boards.greenhouse.io/embed/job_app?for=evil&token=1&gh_jid=4455'],
    ['greenhouse http link', 'http://boards.greenhouse.io/acme/jobs/4455?gh_jid=4455', 'https://boards.greenhouse.io/evil/jobs/1?gh_jid=4455'],
    ['EU greenhouse', 'https://job-boards.eu.greenhouse.io/acme/jobs/4455?gh_jid=4455', 'https://job-boards.eu.greenhouse.io/evil/jobs/1?gh_jid=4455'],
    ['ashby', `https://jobs.ashbyhq.com/acme/x?ashby_jid=${U}`, `https://jobs.ashbyhq.com/evil/y?ashby_jid=${U}`],
    ['lever', 'https://jobs.lever.co/acme/x?gh_jid=4455', 'https://jobs.lever.co/evil/y?gh_jid=4455'],
    ['shared host', 'https://sites.google.com/acme/jobs?gh_jid=4455', 'https://sites.google.com/evil/jobs?gh_jid=4455'],
  ])('another company on one host is a maybe: %s', (_l, stored, page) => {
    const id = add(stored);
    expect(find(page)).toEqual({ maybe: id });
  });
  it('a company page stored at this exact address is the job', () => {
    const id = add('https://acme.test/careers?gh_jid=4455');
    expect(find('https://acme.test/careers?gh_jid=4455')).toEqual({ job: id });
  });
  it('one vendor link with the id is only a maybe, from any site', () => {
    add('');
    add('https://acme.test/unrelated');
    add('https://job-boards.greenhouse.io/acme/jobs/1');
    const id = add('https://job-boards.greenhouse.io/acme/jobs/4455');
    expect(find('https://evil.test/apply?gh_jid=4455')).toEqual({ maybe: id });
    const a = add(`https://jobs.ashbyhq.com/acme/${U}`);
    add(`https://jobs.lever.co/acme/${U}`);
    expect(find(`https://evil.test/apply?ashby_jid=${U}`)).toEqual({ maybe: a });
  });
  it('two vendor links with the id: null', () => {
    add('https://job-boards.greenhouse.io/acme/jobs/4455');
    add('https://job-boards.greenhouse.io/other/jobs/4455');
    expect(find('https://acme.test/apply?gh_jid=4455')).toBeNull();
  });
  it.each([
    ['two gh_jid', 'https://acme.test/apply?gh_jid=4455&gh_jid=1'],
    ['both parameters', `https://acme.test/apply?gh_jid=4455&ashby_jid=${U}`],
    ['another parameter', 'https://acme.test/apply?jid=4455'],
    ['id as text in the path', 'https://acme.test/gh_jid=4455'],
    ['junk after the id', 'https://acme.test/apply?gh_jid=4455x'],
    ['not http', 'ftp://acme.test/apply?gh_jid=4455'],
    ['not a URL', 'acme.test/apply?gh_jid=4455'],
  ])('null: %s', (_l, page) => {
    add('https://job-boards.greenhouse.io/acme/jobs/4455');
    add('https://acme.test/careers?gh_jid=4455');
    add('https://acme.test/careers?jid=4455&gh_jid=4455x');
    expect(find(page)).toBeNull();
  });
  it('a port is another site', () => {
    add('https://acme.test:8443/careers?gh_jid=4455');
    expect(find('https://acme.test/apply?gh_jid=4455')).toBeNull();
  });
});

describe('jobForPage and a job\'s other posts', () => {
  it('a page stored as another post is a question about its job, by its link or by the same posting', () => {
    const id = add('https://www.linkedin.com/jobs/view/1');
    post(id, 'https://acme.test/careers/x');
    post(id, `https://jobs.ashbyhq.com/acme/${U}`);
    expect(find('https://www.acme.test/careers/x/?utm_source=a')).toEqual({ maybe: id, other: true });
    expect(find(`https://jobs.ashbyhq.com/ACME/${U}/application?x=1`)).toEqual({ maybe: id, other: true });
    expect(find('https://acme.test/careers/y')).toBeNull();
    expect(find(`https://jobs.ashbyhq.com/other/${U}`)).toBeNull();
  });
  it('a Rippling form is its job, whatever its address carries, and whichever of the two is the longer (backlog 304)', () => {
    const at = `https://ats.rippling.com/acme/jobs/${U}`, form = `${at}/apply?jobBoardSlug=acme&jobId=${U}&step=application`;
    const other = `https://ats.rippling.com/acme/jobs/${U.replace(/6$/, '7')}/apply?step=application`;
    const id = add('https://acme.test/careers/x');
    post(id, `${at}/apply`);
    expect(find(form)).toEqual({ maybe: id, other: true });
    h.db.update(jobPosts).set({ linkedAt: new Date() }).run();
    expect([find(form), find(`${at}/apply?step=review`), find(at), find(other)]).toEqual([{ job: id, other: true }, { job: id, other: true }, { job: id, other: true }, null]);
  });
  it('a job stored by its long Rippling form link is found from the short one', () => {
    const id = add(`https://ats.rippling.com/acme/jobs/${U}/apply?step=application`);
    expect([find(`https://ats.rippling.com/acme/jobs/${U}`), find(`https://ats.rippling.com/other/jobs/${U}`)]).toEqual([{ job: id }, null]);
  });
  it('a job\'s own link comes first; another post comes before a job number', () => {
    const own = add('https://acme.test/careers/x');
    const other = add('https://www.linkedin.com/jobs/view/1');
    post(other, 'https://acme.test/careers/x');
    expect(find('https://acme.test/careers/x')).toEqual({ job: own });
    add('https://acme.test/careers?gh_jid=4455');
    post(other, 'https://acme.test/apply?gh_jid=4455');
    expect(find('https://acme.test/apply?gh_jid=4455')).toEqual({ maybe: other, other: true });
  });
  it('a removed link is not one', () => {
    const id = add('https://www.linkedin.com/jobs/view/1');
    post(id, 'https://acme.test/careers/x', true);
    post(id, `https://jobs.ashbyhq.com/acme/${U}`, true);
    expect(find('https://acme.test/careers/x')).toBeNull();
    expect(find(`https://jobs.ashbyhq.com/acme/${U}/application`)).toBeNull();
  });
  it('with a frame: the frame\'s posting first, then the page as it stands, never the page\'s own posting', () => {
    const a = add('https://www.linkedin.com/jobs/view/1');
    const b = add('https://www.linkedin.com/jobs/view/2');
    post(a, 'https://boards.greenhouse.io/acme/jobs/4455');
    post(b, 'https://acme.test/careers/x');
    expect(find('https://acme.test/careers/x', frame)).toEqual({ maybe: a, other: true });
    expect(find('https://acme.test/careers/x', 'https://evil.test/f')).toEqual({ maybe: b, other: true });
    expect(find('https://job-boards.greenhouse.io/acme/jobs/4455?x=1', 'https://evil.test/f')).toBeNull();
  });

  it('copies of one posting under two jobs: the newest one\'s job, and what was said of the other does not make it sure', () => {
    const a = add('https://acme.test/a'), b = add('https://acme.test/b');
    /** A finished copy of `of` under the posting's link `url`; `note`: the user's own words, else the app's move is not said. */
    const copyOf = (of: number, url: string) => {
      const id = add(url);
      h.db.update(jobs).set({ status: 'done', outcome: 'Abandoned', duplicateOf: of }).where(eq(jobs.id, id)).run();
      h.db.insert(statusEvents).values({ jobId: id, fromStatus: 'initialized', toStatus: 'done', outcome: 'Abandoned', note: 'duplicate', undoJson: '{}', at: new Date() }).run();
      return id;
    };
    copyOf(a, 'https://boards.greenhouse.io/acme/jobs/31');
    const newest = copyOf(b, 'https://job-boards.greenhouse.io/acme/jobs/31');
    // the newest is the app's own, unanswered: nothing said about b
    const run = h.db.insert(runs).values({ jobId: newest, kind: 'match', state: 'done', outputJson: JSON.stringify({ copyOf: b, checked: [b], failed: false, confidence: 90 }), createdAt: new Date() }).returning({ id: runs.id }).get().id;
    h.db.update(statusEvents).set({ note: null, undoJson: null, dupRun: run }).where(eq(statusEvents.jobId, newest)).run();
    expect(find('https://job-boards.greenhouse.io/embed/job_app?for=acme&token=31')).toEqual({ maybe: b, other: true });
  });
});
