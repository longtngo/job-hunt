import { QueryClientProvider } from '@tanstack/react-query';
import { createQueryClient } from '../api/query-client';
import { fireEvent, render, screen } from '@testing-library/react';
import { DAY, type CompanyView, type JobDetail, type JobSummary, type LearningData, type Summaries, type SkillsData } from '@jh/shared';

export const job = (id: number, o: Partial<JobSummary> = {}): JobSummary => ({
  id, url: `https://x.test/${id}`, status: 'ingested', outcome: null, company: `Co${id}`, companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: 'Berlin', salary: '$100k', salaryShort: '$100k', techs: ['Go'], score: 7, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01', roundCount: 0, why: null, archived: false, isNew: false, movedBack: false, snoozedFrom: null, snoozeUntil: null, wokeAt: null, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null, similarApplied: null, matchFailed: false, matchedBy: null, applyAgain: false, copyBlock: false, blockedBy: null, followUpOn: null, followUpReason: null, hasChat: false, stopped: !!o.duplicateOf && !o.applyAgain && o.status === 'initialized', ...o,
});

/** The Profile's learning section with nothing rated yet; a page that renders the Profile needs an answer for it. */
export const noLearning: LearningData = {
  rated: 0, ratedNames: [], dealbreakers: [], lessons: 0, comments: 0, ruleMin: 2, agreement: { counted: 0, last: { within: 0, of: 0 }, all: { within: 0, of: 0 }, trend: [null, null, null, null, null, null, null], dropped: null },
  differ: [], prefs: [], use: true, signals: { rated: 0, movedBack: 0, applied: 0, pass: 0, ok: 0, weight: 0 }, run: null,
};

/** F2: a Ladders post with no client, so the API shows the poster as its company (companySource 'poster'), in each state that holds it. */
export const posterJob = { company: 'Ladders', companySource: 'poster', via: ['Ladders', 'Dice'] } as const satisfies Partial<JobSummary>;
export const POSTED_BY = 'posted by Ladders → Dice';
export const posterStates: [string, Partial<JobSummary>][] = [
  ['while the client search runs', { ...posterJob, progress: { step: 3, label: 'Looking for the client Ladders is hiring for', phase: 'finding' } }],
  ['after the client search failed', { ...posterJob, error: { run: 'research', kind: 'unknown', message: 'boom' } }],
  ['after the quick check skipped research', { ...posterJob, researchSkipped: { reason: 'Sales role.' } }],
];

/** One line per subsection, as new research stores them. */
export const SUMMARIES: Summaries = {
  overview: 'Well liked, with slower promotions.', about: 'Makes a CRM.', culture: 'Pragmatic.', career: 'Slow promotions.', worklife: 'Rated well.',
  leadership: 'Founder CEO.', outlook: 'Profitable.', other: 'Interviews take a month.',
};

/** A direct post's company section: research done for this job two days ago (fresh, so opening it asks for no stale refresh). */
export const company = (o: Partial<CompanyView> = {}): CompanyView => ({
  client: { name: 'Co1', how: 'post' }, sinceRead: true, refreshing: false,
  research: { name: 'Co1', researchedAt: new Date(Date.now() - 2 * DAY).toISOString(), keptUntil: new Date(Date.now() + 28 * DAY).toISOString(), stale: false, forJob: null, own: true, old: false, summaries: SUMMARIES, facts: [
    { key: 'size', value: '~1,000 employees', sources: ['https://linkedin.com/company/acme'], vsPost: 'confirmed' },
    { key: 'employee_sentiment', value: 'Mostly positive', sources: [], vsPost: 'not_in_post' },
    { key: 'benefits', value: 'Soft PTO cap', sources: ['https://reddit.com/r/x'], vsPost: 'conflicting' },
  ] },
  pay: null, ...o,
});

/** The default detail's parse: a direct post (no posters). */
export const parse: NonNullable<JobDetail['parse']> = { companyName: 'Acme', positionTitle: 'Engineer', location: 'Berlin', workMode: 'Remote', salary: null, technologies: ['Go'], description: 'Build things.', benefits: [], companyClaims: [], postedBy: [] };

export const detail = (id: number, o: Partial<JobDetail> = {}): JobDetail => ({
  ...job(id, o), notes: '', timeline: [{ fromStatus: null, toStatus: 'initialized', outcome: null, note: null, at: '2026-11-19T10:00:00.000Z' }],
  noProfile: false, rounds: [], profileVersion: null, scoredAt: null, pasted: false, learning: null,
  skillScore: null, skillCounts: null, scoreShare: null, scoreLine: 6,
  parse, postRange: null,
  companyResearch: company(), companyJobs: [],
  scoreDetail: { score: 7, rationale: 'Strong match.', strengths: ['TS'], gaps: ['Go'], dealbreakersHit: [] }, yourScores: {},
  ...o,
});

// The production client (MutationCache toast included); only query retry is switched off so failures show at once.
export const testQueryClient = () => {
  const qc = createQueryClient();
  qc.setDefaultOptions({ ...qc.getDefaultOptions(), queries: { retry: false } });
  return qc;
};

export const renderWithClient = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={testQueryClient()}>{ui}</QueryClientProvider>);

/** Opens the avatar menu the way Radix opens it in jsdom (a primary-button pointerdown; click does not) and returns the menu. */
export const openProfileMenu = async (): Promise<HTMLElement> => {
  fireEvent.pointerDown(await screen.findByRole('button', { name: /^Profile menu/ }), { button: 0, ctrlKey: false });
  return screen.findByRole('menu');
};

/** Opens the job detail's `⋯` menu the same way and returns it: a closed Radix menu renders nothing, so an absence check only means
 * something once the menu is open. */
export const openActions = async (): Promise<HTMLElement> => {
  const more = await screen.findByRole('button', { name: /^More actions/ });
  fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
  fireEvent.click(more); // the phone layout's sheet opens on the click
  return screen.findByRole('menu');
};

/** Opens the follow-up menu: the line under the facts when that is the button (backlog 65), else its entry in `⋯`. The page draws the
 * line once the job is read, so the bar is waited for first: whichever of the two holds the menu is taken then. */
export const openFollow = async () => {
  const more = await screen.findByRole('button', { name: /^More actions/ });
  const line = document.querySelector<HTMLElement>('[data-follow-line]');
  if (line) { fireEvent.pointerDown(line, { button: 0, ctrlKey: false }); fireEvent.click(line); return; }
  fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole('menuitem', { name: /^(Set follow-up|Follow up )/ }));
};

/** Shows a tab of the job's view (Radix selects a tab on mousedown, not click). */
export const openTab = async (name: string | RegExp) => fireEvent.mouseDown(await screen.findByRole('tab', { name }), { button: 0, ctrlKey: false });

/** GET /skills with an empty list: what the Settings controls read is in `settings`. */
export const skillsData = (settings: Partial<SkillsData['settings']> = {}): SkillsData => ({
  skills: [], settings: { window: 5, share: 80, mode: 'on', autoResume: true, autoLinkedin: true, ...settings },
  list: { state: 'none', error: null, current: false, madeAt: null, changed: [], sources: { resume: false, linkedin: false }, canStop: false, held: null, change: null },
  matches: { none: 0, queued: 0, running: 0, done: 0, failed: 0 }, lastError: null, paused: false,
});
