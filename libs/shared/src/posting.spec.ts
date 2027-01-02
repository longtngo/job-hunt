import { describe, expect, it } from 'vitest';
import { isVendorHost, postingOf, sentPage } from './posting';

const U = '0b6c9a1e-1111-4222-8333-944455556666';
const gh = (board: string, id: string | null) => ({ vendor: 'greenhouse', board, id, url: `https://job-boards.greenhouse.io/${board}${id ? `/jobs/${id}` : ''}` });
const ashby = (id: string | null) => ({ vendor: 'ashby', board: 'acme', id, url: `https://jobs.ashbyhq.com/acme${id ? `/${id}` : ''}` });
const lever = (id: string | null, host = 'jobs.lever.co') => ({ vendor: 'lever', board: 'acme', id, url: `https://${host}/acme${id ? `/${id}` : ''}` });

const rippling = (id: string | null) => ({ vendor: 'rippling', board: 'acme', id, url: `https://ats.rippling.com/acme/jobs${id ? `/${id}` : ''}` });

describe('postingOf', () => {
  it.each([
    [`https://ats.rippling.com/acme/jobs/${U}`, rippling(U)],
    [`https://ats.rippling.com/acme/jobs/${U}/apply`, rippling(U)],
    [`https://ats.rippling.com/acme/jobs/${U}/apply/?jobBoardSlug=acme&jobId=${U}&step=application`, rippling(U)],
    [`https://ats.rippling.com/en-GB/acme/jobs/${U}/apply?step=review`, rippling(U)],
    [`https://ats.rippling.com/fr/acme/jobs/${U}`, rippling(U)],
    ['https://ats.rippling.com/acme/jobs', rippling(null)],
    ['https://job-boards.greenhouse.io/embed/job_app?for=acme&token=4455', gh('acme', '4455')],
    ['https://boards.greenhouse.io/embed/job_app?for=acme&token=4455&gh_src=x', gh('acme', '4455')],
    ['https://boards.greenhouse.io/embed/job_app/?token=4455&for=acme', gh('acme', '4455')],
    ['https://job-boards.greenhouse.io/acme/jobs/4455', gh('acme', '4455')],
    ['https://boards.greenhouse.io/acme/jobs/4455/?gh_jid=4455', gh('acme', '4455')],
    ['https://job-boards.greenhouse.io/acme', gh('acme', null)],
    ['https://job-boards.greenhouse.io/acme/', gh('acme', null)],
    [`https://jobs.ashbyhq.com/acme/${U}`, ashby(U)],
    [`https://jobs.ashbyhq.com/acme/${U}/`, ashby(U)],
    [`https://jobs.ashbyhq.com/acme/${U}/application`, ashby(U)],
    [`https://jobs.ashbyhq.com/acme/${U}/application/?embed=js`, ashby(U)],
    [`https://jobs.ashbyhq.com/acme/${U}?embed=js`, ashby(U)],
    ['https://jobs.ashbyhq.com/acme', ashby(null)],
    [`https://jobs.lever.co/acme/${U}`, lever(U)],
    [`https://jobs.lever.co/acme/${U}/apply`, lever(U)],
    [`https://jobs.lever.co/acme/${U}/apply/`, lever(U)],
    [`https://jobs.eu.lever.co/acme/${U}`, lever(U, 'jobs.eu.lever.co')],
    [`https://jobs.eu.lever.co/acme/${U}/apply`, lever(U, 'jobs.eu.lever.co')],
    ['https://jobs.lever.co/acme', lever(null)],
  ])('%s', (url, want) => expect(postingOf(url)).toEqual(want));

  it('board and id compare in lower case; the link keeps the board as written', () => {
    expect(postingOf(`https://jobs.ashbyhq.com/AcMe/${U.toUpperCase()}`)).toEqual({ vendor: 'ashby', board: 'acme', id: U, url: `https://jobs.ashbyhq.com/AcMe/${U}` });
  });

  it('a board of 64 characters is read', () => {
    const b = 'a'.repeat(64);
    expect(postingOf(`https://jobs.lever.co/${b}`)?.board).toBe(b);
  });

  const em = 'https://job-boards.greenhouse.io/embed/job_app';
  it.each([
    ['two for', `${em}?for=acme&for=evil&token=1`],
    ['two token', `${em}?for=acme&token=1&token=2`],
    ['no token', `${em}?for=acme`],
    ['no for', `${em}?token=1`],
    ['token not a number', `${em}?for=acme&token=1x`],
    ['for with a space', `${em}?for=a%20b&token=1`],
    ['for of dots', `${em}?for=..&token=1`],
    ['other embed path', 'https://job-boards.greenhouse.io/embed/job_board?for=acme'],
    ['other embed path with both', 'https://job-boards.greenhouse.io/embed/job_board?for=acme&token=1'],
    ['jobs with no id', 'https://job-boards.greenhouse.io/acme/jobs'],
    ['embed alone', 'https://job-boards.greenhouse.io/embed'],
    ['a port', `https://jobs.lever.co:8443/acme/${U}`],
    ['http', `http://jobs.lever.co/acme/${U}`],
    ['evil.test', `https://evil.test/acme/${U}`],
    ['suffix host', 'https://job-boards.greenhouse.io.evil.test/acme/jobs/1'],
    ['EU greenhouse (unconfirmed)', 'https://job-boards.eu.greenhouse.io/acme/jobs/1'],
    ['vendor as userinfo', `https://jobs.ashbyhq.com@evil.test/acme/${U}`],
    ['userinfo on a vendor', `https://x@jobs.ashbyhq.com/acme/${U}`],
    ['password only', `https://:x@jobs.ashbyhq.com/acme/${U}`],
    ['board of 65', `https://jobs.lever.co/${'a'.repeat(65)}`],
    ['%20 in board', 'https://jobs.lever.co/a%20b'],
    ['$ in board', 'https://jobs.lever.co/a$b'],
    ['newline-encoded board', 'https://jobs.lever.co/a%0Ab'],
    ['* in board', 'https://jobs.lever.co/a*b'],
    ['| in board', 'https://jobs.lever.co/a|b'],
    ['[ in board', 'https://jobs.lever.co/a[b'],
    ['no path', 'https://jobs.lever.co/'],
    ['double slash', `https://jobs.lever.co//acme/${U}`],
    ['lever id not a UUID', 'https://jobs.lever.co/acme/123'],
    ['ashby id with junk', `https://jobs.ashbyhq.com/acme/${U}x`],
    ['ashby /apply', `https://jobs.ashbyhq.com/acme/${U}/apply`],
    ['lever /application', `https://jobs.lever.co/acme/${U}/application`],
    ['one segment too many', `https://jobs.lever.co/acme/${U}/apply/x`],
    ['greenhouse /apply', 'https://job-boards.greenhouse.io/acme/jobs/1/apply'],
    ['greenhouse not /jobs/', 'https://job-boards.greenhouse.io/acme/job/1'],
    ['greenhouse id not a number', 'https://job-boards.greenhouse.io/acme/jobs/abc'],
    ['rippling id not a UUID', 'https://ats.rippling.com/acme/jobs/12'],
    ['rippling not /jobs/', `https://ats.rippling.com/acme/job/${U}`],
    ['rippling with more after it', `https://ats.rippling.com/acme/jobs/${U}/apply/x`],
    ['rippling with two before /jobs/, the first no language', `https://ats.rippling.com/other/acme/jobs/${U}`],
    ['rippling, no board', `https://ats.rippling.com/jobs/${U}`],
    ['rippling, a board alone', 'https://ats.rippling.com/acme'],
    ['another rippling host', `https://app.rippling.com/acme/jobs/${U}`],
    ['not a URL', 'jobs.lever.co/acme'],
    ['empty', ''],
  ])('null: %s', (_l, url) => expect(postingOf(url)).toBeNull());
});

// Fill the form works on Rippling as on any site: its frames and its one yes per site are not the vendors' (backlog 304).
it('a Rippling page is a posting, and no vendor host', () => {
  expect(['ats.rippling.com', 'jobs.lever.co', 'jobs.ashbyhq.com', 'boards.greenhouse.io'].map(isVendorHost)).toEqual([false, true, true, true]);
});

describe('sentPage', () => {
  it('Rippling has none we know', () => expect(sentPage(`https://ats.rippling.com/acme/jobs/${U}/confirmation`)).toBeNull());

  it.each([
    ['https://job-boards.greenhouse.io/Acme/jobs/1/confirmation', 'greenhouse acme 1'],
    ['https://boards.greenhouse.io/acme/jobs/1/confirmation/?gh_src=x', 'greenhouse acme 1'],
    ['https://job-boards.greenhouse.io/embed/job_app/confirmation?for=acme&token=1', 'greenhouse acme 1'],
    [`https://jobs.lever.co/acme/${U}/thanks`, `lever acme ${U}`],
  ])('%s', (url, want) => {
    const p = sentPage(url)!;
    expect(`${p.vendor} ${p.board} ${p.id}`).toBe(want);
  });
  it.each([
    'https://job-boards.greenhouse.io/acme/jobs/1', 'https://job-boards.greenhouse.io/acme/confirmation', 'https://acme.test/confirmation', `https://jobs.lever.co/acme/${U}/confirmation`,
    `https://jobs.ashbyhq.com/acme/${U}/confirmation`, 'https://job-boards.greenhouse.io.evil.test/acme/jobs/1/confirmation', 'https://job-boards.greenhouse.io/acme/jobs/1#/confirmation', 'x',
  ])('not %s', (url) => expect(sentPage(url)).toBeNull());
});
