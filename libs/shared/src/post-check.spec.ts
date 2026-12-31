import { describe, expect, it } from 'vitest';
import { classifyPost, ClosedReason } from './post-check';

const LI = 'https://www.linkedin.com/jobs/view/1000000001';
const TITLE = 'Full Stack Engineer';
const HEAD = [TITLE, '', 'United States · 1 hour ago · 10 people clicked apply', '', 'Promoted by hirer · Responses managed off LinkedIn', '', 'Remote', 'Full-time'];
const PREMIUM = ['Use AI to assess how you fit', 'Show match details'];
const page = (...lines: string[]) => lines.join('\n');
/** A LinkedIn page: what stands in the place of "Apply" is the argument. */
const li = (...mid: string[]) => page('Skip to main content', ...HEAD, ...mid, 'Save', ...PREMIUM, 'About the job', 'We build things.');

const NOT_ACCEPTING = { result: 'closed', reason: { code: 'not_accepting', said: 'No longer accepting applications' } };
const NOT_CURRENTLY = { result: 'closed', reason: { code: 'not_accepting', said: 'Not currently accepting applications' } };
const REMOVED = { result: 'closed', reason: { code: 'removed', said: 'Sorry, this job was removed' } };
const unavailable = (said: string) => ({ result: 'closed', reason: { code: 'unavailable', said } });
const DICE_GONE = unavailable('Sorry this job is no longer available');
const REMOTEOK_GONE = unavailable('Looks like this career opportunity is no longer available');
const OPEN = { result: 'open' };
const unsure = (why: 'no-rule' | 'no-title' | 'no-about' | 'no-apply') => ({ result: 'unsure', why });

const BUILTIN = 'https://builtin.com/job/some-role/1000002';
const DICE = 'https://www.dice.com/job-detail/00000000';
const REMOTEOK = 'https://remoteok.com/remote-jobs/101';
const LEVER = 'https://jobs.lever.co/acme/abc123';

const post = (...extra: string[]) => page('Jobs', TITLE, ...extra, 'Requirements: TypeScript.');

describe('classifyPost', () => {
  it.each<[string, string, string | null, string, object]>([
    ['LinkedIn open', LI, TITLE, li('Apply'), OPEN],
    ['LinkedIn open with Easy Apply', LI, TITLE, li('Easy Apply'), OPEN],
    ['LinkedIn closed', LI, TITLE, li('No longer accepting applications'), NOT_ACCEPTING],
    ['LinkedIn closed, the other sentence with a dot', LI, TITLE, li('Not currently accepting applications.'), NOT_CURRENTLY],
    ['LinkedIn closed, other case and spacing', LI, TITLE, li('  NO LONGER   accepting applications '), NOT_ACCEPTING],
    ['LinkedIn closed even with an Apply line', LI, TITLE, li('No longer accepting applications', 'Apply'), NOT_ACCEPTING],
    ['LinkedIn title inside a longer line, other case', LI, TITLE.toUpperCase(), page(`${TITLE} (Remote)`, 'No longer accepting applications', 'About the job'), NOT_ACCEPTING],
    ['LinkedIn apex host', 'https://linkedin.com/jobs/view/1', TITLE, li('Apply'), OPEN],
    ['two final dots', LI, TITLE, li('No longer accepting applications..'), unsure('no-apply')],
    ['sentence only after About the job', LI, TITLE, page(li('Apply'), 'No longer accepting applications'), OPEN],
    ['sentence after About the job and no Apply', LI, TITLE, page(li(), 'No longer accepting applications'), unsure('no-apply')],
    ['sentence before the title', LI, TITLE, page('No longer accepting applications', ...HEAD, 'Apply', 'About the job'), OPEN],
    ['sentence inside a longer line', LI, TITLE, li('No longer accepting applications for this team'), unsure('no-apply')],
    ['sentence at the end of a longer line', LI, TITLE, li('Note: No longer accepting applications'), unsure('no-apply')],
    ['an unknown closing sentence', LI, TITLE, li('This job is closed'), unsure('no-apply')],
    ['Apply only inside a longer line', LI, TITLE, li('Apply to similar jobs'), unsure('no-apply')],
    ['Apply only after About the job', LI, TITLE, page(li(), 'Apply'), unsure('no-apply')],
    ['Apply only before the title', LI, TITLE, page('Apply', ...HEAD, 'About the job'), unsure('no-apply')],
    ['no About the job', LI, TITLE, page(...HEAD, 'No longer accepting applications', 'Apply'), unsure('no-about')],
    ['title only after About the job', LI, TITLE, page('Apply', 'About the job', TITLE), unsure('no-title')],
    ['title nowhere', LI, 'Data Scientist', li('No longer accepting applications'), unsure('no-title')],
    ['null title', LI, null, li('No longer accepting applications'), unsure('no-title')],
    ['empty title', LI, '', li('Apply'), unsure('no-title')],
    ['blank title', LI, '   ', li('Apply'), unsure('no-title')],
    ['empty title on a host with an open sign', LEVER, '', post(), unsure('no-title')],
    ['null title on a host with an open sign', BUILTIN, null, post(), unsure('no-title')],
    ['Built In removed', BUILTIN, TITLE, post('Sorry, this job was removed at 08:18 a.m. (UTC) on Tuesday, Jan 20, 2026'), REMOVED],
    ['Built In removed, title unknown', BUILTIN, null, post('Sorry, this job was removed'), REMOVED],
    ['Built In sentence inside a longer line', BUILTIN, TITLE, post('We said: Sorry, this job was removed'), OPEN],
    ['Built In open', BUILTIN, TITLE, post(), OPEN],
    ['Built In without the title', BUILTIN, 'Data Scientist', post(), unsure('no-title')],
    ['Dice closed, title still there', DICE, TITLE, post('Sorry this job is no longer available. The Similar Jobs shown below might interest you.'), DICE_GONE],
    ['Dice open is never open', DICE, TITLE, post(), unsure('no-rule')],
    ['RemoteOK closed', REMOTEOK, TITLE, page('Looks like this career opportunity is no longer available. Check more amazing opportunities below ↓'), REMOTEOK_GONE],
    ['RemoteOK open', REMOTEOK, TITLE, post(), OPEN],
    ["one host's sentence on another host", LEVER, TITLE, post('Sorry, this job was removed'), OPEN],
    ['Lever open, a text about closed tickets', LEVER, TITLE, post('This role is for someone who measures their work by whether customers use it, not by tickets closed.'), OPEN],
    ['Ashby open', 'https://jobs.ashbyhq.com/acme/abc', TITLE, post(), OPEN],
    ['Greenhouse job-boards open', 'https://job-boards.greenhouse.io/acme/jobs/1', TITLE, post(), OPEN],
    ['Greenhouse boards open', 'https://boards.greenhouse.io/acme/jobs/1', TITLE, post(), OPEN],
    ['title other case and spacing, anywhere in the text', LEVER, 'full  stack ENGINEER', post(), OPEN],
    ['host name in the query', 'https://example.com/?x=dice.com', TITLE, post('Sorry this job is no longer available.'), unsure('no-rule')],
    ['host name as a suffix', 'https://notdice.com/job/1', TITLE, post('Sorry this job is no longer available.'), unsure('no-rule')],
    ['host name as a prefix', 'https://lever.co.example.com/job/1', TITLE, post(), unsure('no-rule')],
    ['not a link', 'dice.com', TITLE, post('Sorry this job is no longer available.'), unsure('no-rule')],
    ['title only part of a word', LEVER, 'IT', post('Apply to this posting.'), unsure('no-title')],
    ['title only the start of a word', BUILTIN, 'Engineer', page('Engineering jobs'), unsure('no-title')],
    ['title only the end of a word', LEVER, 'Engineer', page('Bioengineer'), unsure('no-title')],
    ['title with a digit after it', LEVER, 'Engineer', page('Engineer2'), unsure('no-title')],
    ['title with a non-ASCII letter after it', LEVER, 'Caf', page('Café'), unsure('no-title')],
    ['title as a word after it was part of one', LEVER, 'IT', page('posting', 'Head of IT, Europe'), OPEN],
    ['title starting with a dot', LEVER, '.NET Developer', page('Senior .NET Developer (Remote)'), OPEN],
    ['title ending with plus signs', LEVER, 'Developer C++', page('Developer C++, Remote'), OPEN],
    ['title ending with a sharp sign', LEVER, 'Developer C#', post('Developer C#'), OPEN],
    ['title with regex characters taken literally', LEVER, 'Developer C++ (Senior)', page('Developer C (Senior)'), unsure('no-title')],
    ['LinkedIn title only part of a word', LI, 'IT', page('posting', 'Apply', 'About the job'), unsure('no-title')],
    ['LinkedIn takes the title line, not a word holding it', LI, 'IT', page('Visit us', 'No longer accepting applications', 'IT', 'Apply', 'About the job'), OPEN],
    // The people block can name the title again: the line that counts is the first.
    ['LinkedIn title again in the people block', LI, TITLE, li('No longer accepting applications', 'People you can reach out to', `A Person, ${TITLE} at Acme`), NOT_ACCEPTING],
    ['LinkedIn closed line only inside the people block', LI, TITLE, li('Apply', 'People you can reach out to', 'No longer accepting applications'), OPEN],
    ['LinkedIn Apply only inside the people block', LI, TITLE, li('People you can reach out to', 'Apply'), unsure('no-apply')],
    // The AI's title can hold more words than the page's: the line above LinkedIn's facts line is the page's title then.
    ['LinkedIn closed, the AI title longer than the page title', LI, `${TITLE}, Client Systems`, li('No longer accepting applications'), NOT_ACCEPTING],
    ['LinkedIn open, the AI title longer than the page title', LI, `${TITLE}, Client Systems`, li('Apply'), OPEN],
    ['LinkedIn longer AI title, facts line that counts applicants', LI, `Senior ${TITLE}`, page(TITLE, 'United States · 1 day ago · Over 100 applicants', 'No longer accepting applications', 'About the job'), NOT_ACCEPTING],
    ['LinkedIn longer AI title, closed line above the page title', LI, `${TITLE}, Client Systems`, page('No longer accepting applications', ...HEAD, 'Apply', 'About the job'), OPEN],
    ['LinkedIn longer AI title that the description names', LI, `${TITLE}, Client Systems`, page(li('No longer accepting applications'), `${TITLE}, Client Systems`), NOT_ACCEPTING],
    ['LinkedIn longer AI title, no facts line', LI, `${TITLE}, Client Systems`, page(TITLE, 'No longer accepting applications', 'About the job'), unsure('no-title')],
    ['LinkedIn page title only part of a word of the AI title', LI, 'Full Stack Engineering', li('No longer accepting applications'), unsure('no-title')],
    ['LinkedIn longer AI title, facts line only after About the job', LI, `${TITLE}, Client Systems`, page('No longer accepting applications', 'About the job', ...HEAD), unsure('no-title')],
    ['LinkedIn longer AI title, a closed card of another job above it', LI, `Senior ${TITLE}`, page('Full Stack', 'United States · 1 day ago · Over 100 applicants', 'No longer accepting applications', TITLE, 'United States · 2 days ago · 5 applicants', 'Apply', 'About the job'), OPEN],
    ['unknown host', 'https://simplify.jobs/p/1', TITLE, post(), unsure('no-rule')],
  ])('%s', (_name, url, title, text, want) => {
    expect(classifyPost(url, title, text)).toEqual(want);
  });
});

describe('ClosedReason', () => {
  it.each([
    [{ code: 'gone' }],
    [{ code: 'gone', status: 404 }],
    [{ code: 'not_accepting', said: 'No longer accepting applications' }],
    [{ code: 'removed', said: 'x' }],
    [{ code: 'unavailable', said: 'x' }],
  ])('parses %j', (r) => expect(ClosedReason.parse(r)).toEqual(r));

  it.each([[{ code: 'removed' }], [{ code: 'other', said: 'x' }], [{ code: 'gone', status: '404' }], [null]])('refuses %j', (r) =>
    expect(ClosedReason.safeParse(r).success).toBe(false),
  );
});
