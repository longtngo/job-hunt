import { QueryClientProvider } from '@tanstack/react-query';
import { detail, noLearning, openProfileMenu, testQueryClient } from '../test/fixtures';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { copy, localDay, type JobSummary } from '@jh/shared';
import { server } from '../test/setup';
import App from './app';

const job = (id: number, o: Partial<JobSummary> = {}): JobSummary => ({
  id, url: `https://x.test/${id}`, status: 'ingested', outcome: null, company: `Co${id}`, companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: null, salary: null, salaryShort: null, techs: ['Go'], score: 7, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01', roundCount: 0, why: null, archived: false, isNew: false, movedBack: false, snoozedFrom: null, snoozeUntil: null, wokeAt: null, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null, similarApplied: null, matchFailed: false, matchedBy: null, applyAgain: false, copyBlock: false, blockedBy: null, followUpOn: null, followUpReason: null, hasChat: false, stopped: !!o.duplicateOf && !o.applyAgain && o.status === 'initialized', ...o,
});
const serve = (body: object) => server.use(http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, ...body })));
const entry = (jobId: number, refresh = false) => ({ jobId, eventId: 100 + jobId, score: 3, below: 5, refresh, at: '2026-11-20T10:00:00.000Z' });
const integrations = () => server.use(http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: null, profile: null, task: null, view: 'none' } })));
const profileButton = () => screen.getByRole('button', { name: /^Profile menu/ });
/** Opens the avatar menu and picks a page from it. */
const goTo = async (page: 'Profile & settings' | 'Integrations') => { await openProfileMenu(); fireEvent.click(screen.getByRole('menuitem', { name: page })); };
let qc: ReturnType<typeof testQueryClient>;
const renderApp = () => {
  qc = testQueryClient();
  return render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
};

describe('App shell', () => {
  beforeEach(() => server.use(
    http.get('*/api/profile', () => HttpResponse.json({ preferences: {}, resumeFile: null, resumeImportedAt: null, version: 1, staleCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, apply: {}, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10, toolCalls: 8 })),
    http.get('*/api/learning', () => HttpResponse.json(noLearning)),
    http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })),
    http.get('*/api/apply/answers', () => HttpResponse.json([])),
    http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
    http.get('*/api/activity', () => HttpResponse.json({ events: [] })),
  ));
  describe('theme', () => {
    it('a stored dark choice puts the dark class on the page', async () => {
      localStorage.setItem('theme', 'dark');
      serve({ jobs: [] });
      renderApp();
      await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
    });
    it('with nothing stored it follows the system: dark when the OS prefers dark', async () => {
      const real = window.matchMedia;
      window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes('dark') })) as never;
      try {
        serve({ jobs: [] });
        renderApp();
        await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
      } finally { window.matchMedia = real; }
    });
    it('a stored light choice leaves the page light', async () => {
      localStorage.setItem('theme', 'light');
      document.documentElement.classList.add('dark');
      serve({ jobs: [] });
      renderApp();
      await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(false));
    });
  });
  it('the Activity tab follows Searches, hides the top-bar Filter, and keeps its filters across tabs; it renders with no jobs', async () => {
    serve({ jobs: [] });
    server.use(http.get('*/api/activity', () => HttpResponse.json({ events: [{ at: `${localDay()}T10:00:00`, kind: 'added', who: 'you', jobId: 1, failed: false, applied: false, text: 'Added', detail: null }] })));
    renderApp();
    const names = (await screen.findAllByRole('tab')).map((t) => t.textContent);
    expect(names.indexOf('Activity')).toBe(names.findIndex((n) => n?.startsWith('Searches')) + 1);
    expect(screen.getByLabelText('Filter')).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Activity' }));
    expect(await screen.findByRole('heading', { name: 'Activity' })).toBeTruthy();
    expect(screen.queryByLabelText('Filter')).toBeNull();
    const job = () => screen.getByRole('radio', { name: 'Job' });
    expect(job().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(job());
    expect(job().getAttribute('aria-checked')).toBe('true');
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^Inbox/ }));
    expect(screen.queryByRole('heading', { name: 'Activity' })).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Activity' }));
    expect((await screen.findByRole('radio', { name: 'Job' })).getAttribute('aria-checked')).toBe('true');
  });
  it('the Searches tab opens the Searches page and shows its dot while a run is going, even with no jobs', async () => {
    serve({ jobs: [] });
    server.use(http.get('*/api/searches', () => HttpResponse.json({ searches: [{ id: 1, name: 'S', queries: '', sites: '', everyHours: null, cap: 10, nextRunAt: null, running: true, last: null, adapters: [] }] })), http.get('*/api/searches/1/runs', () => HttpResponse.json({ runs: [], olderCount: 0 })));
    renderApp();
    const tab = await screen.findByRole('tab', { name: /^Searches/ });
    await waitFor(() => expect(within(tab).getByRole('img', { name: '(a search is running)' })).toBeTruthy());
    fireEvent.mouseDown(tab);
    expect(await screen.findByRole('heading', { name: 'S' })).toBeTruthy();
    expect(screen.queryByText('No jobs yet')).toBeNull();
  });
  it('a malformed search list does not crash the shell', async () => {
    serve({ jobs: [job(1)] });
    server.use(http.get('*/api/searches', () => HttpResponse.json({})));
    renderApp();
    expect(await screen.findByRole('tab', { name: 'Inbox 1' })).toBeTruthy();
    await waitFor(() => expect(qc.getQueryState(['searches'])?.status).toBe('success'));
    expect(screen.getByRole('tab', { name: 'Inbox 1' })).toBeTruthy();
    expect(within(screen.getByRole('tab', { name: /^Searches/ })).queryByRole('img')).toBeNull();
  });
  it('Inbox is the default tab, counts initialized + ingested jobs', async () => {
    serve({
      jobs: [job(1), job(2), job(3, { status: 'initialized', progress: { step: 1, label: 'Reading' } }), job(4), job(5),
        job(6, { status: 'applied' }), job(7, { archived: true })],
    });
    renderApp();
    const tab = await screen.findByRole('tab', { name: 'Inbox 5' });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Job hunt' })).toBeTruthy();
  });

  it('top bar shows the app icon beside the title', async () => {
    serve({ jobs: [job(1)] });
    renderApp();
    await screen.findByRole('tab', { name: 'Inbox 1' });
    const banner = screen.getByRole('banner');
    const icon = banner.querySelector('img');
    expect(icon, 'top bar renders an <img> icon').not.toBeNull();
    if (!icon) return;
    expect(icon.getAttribute('src')).toBe('/icon.svg');
    expect(icon.getAttribute('alt')).toBe('');
    expect(icon.getAttribute('width')).toBe('26');
    expect(icon.getAttribute('height')).toBe('26');
    expect(icon.nextElementSibling).toBe(within(banner).getByRole('heading', { name: 'Job hunt' }));
  });

  it('a job with an open apply run leaves the Inbox count; Applying counts the run and the queue, with what needs you', async () => {
    const r = (id: number, state: string) => ({ id, jobId: id, company: `Co${id}`, title: 'Engineer', score: 7, state, reason: null, turn: null, pos: null, filled: false, line: '', startedAt: null, endedAt: null, jobBack: false });
    serve({ jobs: [job(1, { applying: { runId: 1, state: 'waiting' } }), job(2, { applying: { runId: 2, state: 'queued' } }), job(3, { applying: { runId: 3, state: 'confirm' }, isNew: true }), job(4), job(5, { isNew: true }), job(6, { applying: { runId: 6, state: 'stopped' }, isNew: true })] });
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: r(1, 'waiting'), queue: [r(2, 'queued')], finished: [r(3, 'confirm')], paused: false, enabled: true, needsYou: 2 })));
    renderApp();
    expect(await screen.findByRole('tab', { name: 'Applying 2, 2 needs you' })).toBeTruthy();
    // A stopped run's job is back in the Inbox (Stop puts the job back).
    expect(screen.getByRole('tab', { name: 'Inbox 3, 2 new' })).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^Applying/ }), { button: 0 });
    expect(await screen.findByRole('heading', { name: 'Now' })).toBeTruthy();
    // The filter does not apply to the Applying tab, so it says nothing about no match there.
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter' }), { target: { value: 'zzz' } });
    expect(screen.queryByText(/No jobs match/)).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Board' }), { button: 0 });
    expect(await screen.findByText(/No jobs match/)).toBeTruthy();
  });

  it.each([
    ['Change when it stops', { state: 'review', review: { page: 1, final: true, reason: 'always', unread: [], answered: 0, guessed: 0, fields: [], sentBefore: [] } }],
    ['Settings, Apply for me', { state: 'closed', reason: 'timed-out' }],
  ])('the run panel\'s %s opens Settings on the Apply for me tab; coming back to Settings later opens Profile', async (link, o) => {
    const r = { id: 1, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, reason: null, turn: null, pos: null, filled: true, line: '', startedAt: null, endedAt: '2026-11-28T10:00:00.000Z', jobBack: true, ...o };
    serve({ jobs: [job(1, { applying: { runId: 1, state: 'review' } })] });
    server.use(
      http.get('*/api/apply', () => HttpResponse.json({ now: r, queue: [], finished: [], paused: false, enabled: true, needsYou: 1 })),
      http.get('*/api/apply/runs/1', () => HttpResponse.json({ ...r, control: 'agent', steps: [], questions: [], drafts: [], closeAt: null, keepOpenMin: 10, record: null, host: 'x.test', stepOf: null, page: 1, review: null, ...o })),
      http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
    );
    renderApp();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: /^Applying/ }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Show' }));
    const side = await screen.findByRole('region', { name: 'Apply for me' });
    fireEvent.click(await within(side).findByRole('button', { name: link }));
    expect((await screen.findByRole('tab', { name: 'Apply for me' })).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByRole('heading', { name: 'Before Submit' })).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^Inbox/ }), { button: 0 });
    await goTo('Profile & settings');
    expect((await screen.findByRole('tab', { name: 'Profile' })).getAttribute('aria-selected')).toBe('true');
  });

  it.each([
    ['Change when it stops', { state: 'review', review: { page: 1, final: true, reason: 'always', unread: [], answered: 0, guessed: 0, fields: [], sentBefore: [] } }],
    ['Settings, Apply for me', { state: 'closed', reason: 'timed-out' }],
  ])("at phone width the run panel's %s floats the panel so Settings shows", async (link, o) => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === '(max-width: 900px)', media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    try {
      const r = { id: 1, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, reason: null, turn: null, pos: null, filled: true, line: '', startedAt: null, endedAt: '2026-11-28T10:00:00.000Z', jobBack: true, ...o };
      serve({ jobs: [job(1, { applying: { runId: 1, state: 'review' } })] });
      server.use(
        http.get('*/api/apply', () => HttpResponse.json({ now: r, queue: [], finished: [], paused: false, enabled: true, needsYou: 1 })),
        http.get('*/api/apply/runs/1', () => HttpResponse.json({ ...r, control: 'agent', steps: [], questions: [], drafts: [], closeAt: null, keepOpenMin: 10, record: null, host: 'x.test', stepOf: null, page: 1, review: null, ...o })),
        http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
      );
      renderApp();
      fireEvent.mouseDown(await screen.findByRole('tab', { name: /^Applying/ }), { button: 0 });
      fireEvent.click(await screen.findByRole('button', { name: 'Show' }));
      fireEvent.click(await within(await screen.findByRole('region', { name: 'Apply for me' })).findByRole('button', { name: link }));
      expect(await screen.findByRole('dialog', { name: 'Apply for me, floating' })).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'Apply for me' })).toBeNull();
      expect(await screen.findByRole('heading', { name: 'Before Submit' })).toBeTruthy();
    } finally {
      window.matchMedia = real;
    }
  });

  it('Show opens the run panel beside the app; Expand replaces the app, Pop out floats it over the app, Close removes it', async () => {
    const r = { id: 1, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, state: 'running', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: null, endedAt: null, jobBack: true };
    serve({ jobs: [job(1, { applying: { runId: 1, state: 'running' } })] });
    server.use(
      http.get('*/api/apply', () => HttpResponse.json({ now: r, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })),
      http.get('*/api/apply/runs/1', () => HttpResponse.json({ ...r, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1 })),
      http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
    );
    renderApp();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: /^Applying/ }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Show' }));
    const side = await screen.findByRole('region', { name: 'Apply for me' });
    const main = () => screen.getByRole('banner').parentElement!;
    expect(main().className).toContain('max-[900px]:hidden');
    fireEvent.click(await screen.findByRole('button', { name: 'Expand' }));
    expect(await screen.findByRole('region', { name: 'Run screen' })).toBeTruthy();
    expect(main().className).toMatch(/(^| )hidden( |$)/);
    fireEvent.click(screen.getByRole('button', { name: 'Pop out' }));
    expect(await screen.findByRole('dialog', { name: 'Apply for me, floating' })).toBeTruthy();
    expect(main().className).not.toMatch(/hidden/);
    fireEvent.click(screen.getByRole('button', { name: 'Back to panel' }));
    expect(await screen.findByRole('region', { name: 'Apply for me' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close the side panel' }));
    expect(screen.queryByRole('region', { name: 'Apply for me' })).toBeNull();
    expect(main().className).not.toMatch(/hidden/);
  });

  it("at phone width with a chat tab open the run panel's Settings link shows Settings, not the chat", async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === '(max-width: 900px)', media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    try {
      const o = { state: 'closed', reason: 'timed-out' };
      const r = { id: 1, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, turn: null, pos: null, filled: true, line: '', startedAt: null, endedAt: '2026-11-28T10:00:00.000Z', jobBack: true, ...o };
      serve({ jobs: [job(1, { applying: { runId: 1, state: 'review' } })] });
      server.use(
        http.get('*/api/apply', () => HttpResponse.json({ now: r, queue: [], finished: [], paused: false, enabled: true, needsYou: 1 })),
        http.get('*/api/apply/runs/1', () => HttpResponse.json({ ...r, control: 'agent', steps: [], questions: [], drafts: [], closeAt: null, keepOpenMin: 10, record: null, host: 'x.test', stepOf: null, page: 1, review: null, ...o })),
        http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
        http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false })),
        http.get('*/api/jobs/:id', () => HttpResponse.json(detail(1, { status: 'ingested', company: 'Co1', applying: { runId: 1, state: 'review' } }))),
      );
      renderApp();
      fireEvent.mouseDown(await screen.findByRole('tab', { name: /^Board/ }), { button: 0 });
      fireEvent.click(await screen.findByRole('button', { name: 'Side chat about Co1' }));
      fireEvent.mouseDown(await screen.findByRole('tab', { name: /^Applying/ }), { button: 0 });
      fireEvent.click(await screen.findByRole('button', { name: 'Show' }));
      fireEvent.click(await screen.findByRole('tab', { name: /^🌐 Apply: Co1/ }));
      fireEvent.click(await within(await screen.findByRole('region', { name: 'Apply for me' })).findByRole('button', { name: 'Settings, Apply for me' }));
      expect(await screen.findByRole('dialog', { name: 'Apply for me, floating' })).toBeTruthy();
      expect(await screen.findByRole('heading', { name: 'Before Submit' })).toBeTruthy();
      expect(screen.queryByRole('tab', { name: '💬 Chat: Co1' })).toBeNull(); // the panel is hidden, so no chat tab shows over Settings
    } finally {
      window.matchMedia = real;
    }
  });

  it.each([
    ['Change when it stops', { state: 'review', review: { page: 1, final: true, reason: 'always', unread: [], answered: 0, guessed: 0, fields: [], sentBefore: [] } }],
    ['Settings, Apply for me', { state: 'closed', reason: 'timed-out' }],
  ])("at phone width an expanded run's %s floats the run so Settings shows", async (link, o) => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === '(max-width: 900px)', media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    try {
      const r = { id: 1, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, reason: null, turn: null, pos: null, filled: true, line: '', startedAt: null, endedAt: '2026-11-28T10:00:00.000Z', jobBack: true, ...o };
      serve({ jobs: [job(1, { applying: { runId: 1, state: 'review' } })] });
      server.use(
        http.get('*/api/apply', () => HttpResponse.json({ now: r, queue: [], finished: [], paused: false, enabled: true, needsYou: 1 })),
        http.get('*/api/apply/runs/1', () => HttpResponse.json({ ...r, control: 'agent', steps: [], questions: [], drafts: [], closeAt: null, keepOpenMin: 10, record: null, host: 'x.test', stepOf: null, page: 1, review: null, ...o })),
        http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
      );
      renderApp();
      fireEvent.mouseDown(await screen.findByRole('tab', { name: /^Applying/ }), { button: 0 });
      fireEvent.click(await screen.findByRole('button', { name: 'Show' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Expand' }));
      const screenRegion = await screen.findByRole('region', { name: 'Run screen' });
      fireEvent.click(await within(screenRegion).findByRole('button', { name: link }));
      expect(await screen.findByRole('dialog', { name: 'Apply for me, floating' })).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'Run screen' })).toBeNull();
      expect(await screen.findByRole('heading', { name: 'Before Submit' })).toBeTruthy();
    } finally {
      window.matchMedia = real;
    }
  });

  it('while a run is expanded the side panel steps aside below 900 px; with no expanded run it does not', async () => {
    const r = { id: 1, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, state: 'running', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: null, endedAt: null, jobBack: true };
    serve({ jobs: [job(1, { applying: { runId: 1, state: 'running' } }), job(2)] });
    server.use(
      http.get('*/api/apply', () => HttpResponse.json({ now: r, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })),
      http.get('*/api/apply/runs/1', () => HttpResponse.json({ ...r, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1 })),
      http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
      http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false })),
      http.get('*/api/jobs/:id', () => HttpResponse.json(detail(1, { status: 'ingested', company: 'Co1' }))),
    );
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Side chat about Co2' })); // a chat tab keeps the panel drawn beside the expanded run
    fireEvent.mouseDown(await screen.findByRole('tab', { name: /^Applying/ }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Show' }));
    const aside = () => screen.getByRole('complementary', { name: 'Side panel', hidden: true });
    expect(aside().className).not.toContain('max-[900px]:hidden');
    fireEvent.click(await screen.findByRole('button', { name: 'Expand' }));
    await screen.findByRole('region', { name: 'Run screen' });
    expect(aside().className).toContain('max-[900px]:hidden');
    fireEvent.click(screen.getByRole('button', { name: '⤡ Back to side panel' }));
    await waitFor(() => expect(aside().className).not.toContain('max-[900px]:hidden'));
  });

  it('a Board card\'s 💬 opens that job\'s chat tab', async () => {
    serve({ jobs: [job(1, { company: 'Acme' })] });
    server.use(
      http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false })),
      http.get('*/api/jobs/:id', () => HttpResponse.json(detail(1, { status: 'ingested', company: 'Acme' }))),
    );
    renderApp();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Board' }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Side chat about Acme' }));
    expect((await screen.findByRole('tab', { name: '💬 Chat: Acme' })).getAttribute('aria-selected')).toBe('true');
  });

  it('a floating run\'s ✕ closes it', async () => {
    const r = { id: 1, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, state: 'running', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: null, endedAt: null, jobBack: true };
    serve({ jobs: [job(1, { applying: { runId: 1, state: 'running' } })] });
    server.use(
      http.get('*/api/apply', () => HttpResponse.json({ now: r, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })),
      http.get('*/api/apply/runs/1', () => HttpResponse.json({ ...r, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1 })),
      http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
    );
    renderApp();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: /^Applying/ }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Show' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pop out' }));
    const dock = await screen.findByRole('dialog', { name: 'Apply for me, floating' });
    fireEvent.click(within(dock).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Apply for me, floating' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close the side panel' })).toBeNull(); // the tab is gone, not docked
  });

  it('Add a source… opens AI tools with the add form', async () => {
    serve({ jobs: [job(1)] });
    server.use(
      http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false, sources: [] })),
      http.get('*/api/jobs/:id', () => HttpResponse.json(detail(1, { company: 'Co1' }))),
      http.get('*/api/ai-tools', () => HttpResponse.json({ servers: [], customAllowed: true })),
    );
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Side chat about Co1' }));
    fireEvent.click(await screen.findByRole('button', { name: /contexts available/ }));
    fireEvent.click(screen.getByRole('button', { name: /Add a source…/ }));
    expect(await screen.findByRole('button', { name: 'Next' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'AI tools' }).getAttribute('aria-selected')).toBe('true');
  });

  it('Add a source… left unopened (AI tools still loading) does not open the form on a later visit', async () => {
    serve({ jobs: [job(1)] });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(
      http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false, sources: [] })),
      http.get('*/api/jobs/:id', () => HttpResponse.json(detail(1, { company: 'Co1' }))),
      http.get('*/api/ai-tools', async () => { await gate; return HttpResponse.json({ servers: [], customAllowed: true }); }),
    );
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Side chat about Co1' }));
    fireEvent.click(await screen.findByRole('button', { name: /contexts available/ }));
    fireEvent.click(screen.getByRole('button', { name: /Add a source…/ }));
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Chat' }), { button: 0 });
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    release();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'AI tools' }), { button: 0 });
    fireEvent.click(screen.getByRole('tab', { name: 'AI tools' }));
    expect(await screen.findByRole('button', { name: 'Add server' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  });

  it('Open run adds an Apply tab, 💬 a Chat tab beside it, the popup\'s Chat focuses that tab; Expand keeps the chat tab; Close the side panel removes all', async () => {
    const r = { id: 1, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, state: 'stopped', reason: 'by-you', turn: null, pos: null, filled: false, line: '', startedAt: null, endedAt: null, jobBack: true };
    serve({ jobs: [job(1, { applying: { runId: 1, state: 'stopped' } })] });
    server.use(
      http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [r], paused: false, enabled: true, needsYou: 0 })),
      http.get('*/api/apply/runs/1', () => HttpResponse.json({ ...r, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1 })),
      http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
      http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false })),
      http.get('*/api/jobs/:id', () => HttpResponse.json(detail(1, { status: 'ingested', company: 'Co1', applying: { runId: 1, state: 'stopped' } }))),
    );
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Open run' }));
    expect(await screen.findByRole('tab', { name: /^🌐 Apply: Co1/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Side chat about Co1' }));
    const chat = await screen.findByRole('tab', { name: '💬 Chat: Co1' });
    expect(chat.getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('dialog', { name: /Co1/ })).toBeNull(); // the 💬 did not open the detail
    // The popup's Chat re-focuses the one chat tab and closes the popup.
    fireEvent.click(screen.getByRole('tab', { name: /^🌐 Apply: Co1/ }));
    fireEvent.click(document.querySelector('article[data-job-id="1"]')!);
    const chatBtn = await screen.findByRole('button', { name: '💬 Chat' });
    // The spec puts the ↗ before the text: the arrow is the link's first child NODE, so a text-first link fails.
    const post = await screen.findByRole('link', { name: 'Open post' });
    expect(post.firstChild).toBe(post.querySelector('svg'));
    fireEvent.click(chatBtn);
    await waitFor(() => expect(screen.getAllByRole('tab', { name: '💬 Chat: Co1' })).toHaveLength(1));
    expect(screen.getByRole('tab', { name: '💬 Chat: Co1' }).getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(screen.queryByRole('button', { name: '💬 Chat' })).toBeNull());
    // Expanding the run puts it in the main area; the strip keeps the chat tab.
    fireEvent.click(screen.getByRole('tab', { name: /^🌐 Apply: Co1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(await screen.findByRole('region', { name: 'Run screen' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '💬 Chat: Co1' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close the side panel' }));
    expect(screen.queryByRole('tab', { name: '💬 Chat: Co1' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Run screen' })).toBeNull();
    expect(screen.queryByRole('tab', { name: /^🌐 Apply/ })).toBeNull();
  });

  it('the Inbox tab counts new live Inbox jobs, ignoring the filter, archived and Done jobs', async () => {
    serve({
      jobs: [job(1, { isNew: true }), job(2, { isNew: true, status: 'initialized', progress: { step: 1, label: 'Reading' } }), job(3, { isNew: true }), job(4),
        job(5, { isNew: true, archived: true }), job(6, { isNew: true, status: 'done' })],
    });
    renderApp();
    expect(await screen.findByRole('tab', { name: 'Inbox 4, 3 new' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filter'), { target: { value: 'Co4' } });
    expect(screen.getByRole('tab', { name: 'Inbox 4, 3 new' })).toBeTruthy();
  });

  it('with no new jobs the Inbox tab shows only its count', async () => {
    serve({ jobs: [job(1), job(2)] });
    renderApp();
    expect(await screen.findByRole('tab', { name: 'Inbox 2' })).toBeTruthy();
  });

  it('Mark all viewed is in the Inbox tab only', async () => {
    serve({ jobs: [job(1, { isNew: true }), job(2, { isNew: true }), job(3, { isNew: true })] });
    renderApp();
    const panel = () => within(document.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]')!);
    await screen.findByRole('button', { name: 'Mark all viewed' });
    expect(panel().getByRole('button', { name: 'Mark all viewed' })).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Board' }), { button: 0 });
    await waitFor(() => expect(panel().queryByRole('button', { name: 'Mark all viewed' })).toBeNull());
  });

  it('AI paused shows the copy banner; Resume posts /api/ai/resume', async () => {
    serve({ jobs: [job(1)], aiPaused: { kind: 'ai_auth', message: 'x' } });
    let hit = false;
    server.use(http.post('*/api/ai/resume', () => { hit = true; return new HttpResponse(null, { status: 201 }); }));
    renderApp();
    expect(await screen.findByText(/Claude is logged out/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(hit).toBe(true));
  });

  it('fetch error shows the server screen; Try again refetches', async () => {
    let down = true; // down until Try again: a list asked for by a second mount must not find it back
    server.use(http.get('*/api/jobs', () => (down ? new HttpResponse(null, { status: 500 }) : HttpResponse.json({ jobs: [job(1)], noProfile: false, rejected: [], line: 5 }))));
    renderApp();
    expect(await screen.findByText("Can't reach the job hunt server")).toBeTruthy();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('tab', { name: 'Inbox 1' });
    expect(screen.queryByText("Can't reach the job hunt server")).toBeNull();
  });

  it('no profile: a banner offers Profile & settings; with a profile there is none', async () => {
    serve({ jobs: [job(1, { score: null })], noProfile: true });
    renderApp();
    expect(await screen.findByText(copy.fitNeedsProfile)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Set up profile' }));
    await waitFor(() => expect(profileButton().getAttribute('aria-current')).toBe('page'));
    serve({ jobs: [job(1)], noProfile: false });
    await act(async () => { await qc.invalidateQueries({ queryKey: ['jobs'] }); });
    await waitFor(() => expect(screen.queryByText(copy.fitNeedsProfile)).toBeNull());
  });

  it('the no-profile banner also shows above the empty screen', async () => {
    serve({ jobs: [], noProfile: true });
    renderApp();
    expect(await screen.findByText('No jobs yet')).toBeTruthy();
    expect(screen.getByText(copy.fitNeedsProfile)).toBeTruthy();
  });

  it('the server screen names no data path', async () => {
    server.use(http.get('*/api/jobs', () => new HttpResponse(null, { status: 500 })));
    renderApp();
    await screen.findByText("Can't reach the job hunt server");
    expect(screen.queryByText(/\.job-hunt|sqlite/)).toBeNull();
  });

  it('a job still being read is named by its link, and the filter matches the link', async () => {
    serve({ jobs: [job(1, { company: null, title: null, score: null, status: 'initialized', progress: { step: 1, label: 'Reading' }, url: 'https://www.jobs.example.com/careers/rust-dev/?utm=1' }), job(2, { company: 'Other' })] });
    renderApp();
    expect(await screen.findByText('jobs.example.com/careers/rust-dev')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filter'), { target: { value: 'RUST-dev' } });
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.queryByText('Other')).toBeNull();
  });

  it('zero jobs shows No jobs yet', async () => {
    serve({ jobs: [] });
    renderApp();
    expect(await screen.findByText('No jobs yet')).toBeTruthy();
  });

  it('with no live jobs the Applying tab still shows its own page, not the shared empty screen', async () => {
    serve({ jobs: [] });
    renderApp();
    await screen.findByText('No jobs yet');
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^Applying/ }), { button: 0 });
    expect(await screen.findByRole('heading', { name: 'Nothing to apply for' })).toBeTruthy();
    expect(screen.queryByText('No jobs yet')).toBeNull();
  });

  it('the filter placeholder names everything it matches, the place included', async () => {
    serve({ jobs: [job(1)] });
    renderApp();
    expect((await screen.findByLabelText('Filter')).getAttribute('placeholder')).toBe('Filter by company, title, tech, place');
  });

  it('filter with no match shows banner; Clear filter restores', async () => {
    serve({ jobs: [job(1), job(2, { techs: ['Rust'], company: 'Acme' })] });
    renderApp();
    const box = await screen.findByLabelText('Filter');
    fireEvent.change(box, { target: { value: 'kotlin' } });
    expect(screen.getByText(/No jobs match "kotlin"/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
    expect((box as HTMLInputElement).value).toBe('');
    expect(screen.queryByText(/No jobs match/)).toBeNull();
  });

  it('filter matches company, title and techs case-insensitively', async () => {
    serve({ jobs: [job(1, { company: 'Acme', techs: ['Rust'] }), job(2, { company: 'Zed', title: 'Designer', techs: [] })] });
    renderApp();
    const box = await screen.findByLabelText('Filter');
    for (const q of ['ACME', 'rUST', 'design']) {
      fireEvent.change(box, { target: { value: q } });
      expect(screen.queryByText(/No jobs match/)).toBeNull();
      expect(screen.getAllByRole('article')).toHaveLength(1);
    }
  });

  it('filter also matches the poster names a post came through', async () => {
    serve({ jobs: [job(1, { company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders', 'Dice'] }), job(2)] });
    renderApp();
    const box = await screen.findByLabelText('Filter');
    for (const q of ['ladders', 'DICE']) {
      fireEvent.change(box, { target: { value: q } });
      expect(screen.getAllByRole('article').map((a) => within(a).getByText(/^Client not named/).textContent)).toEqual(['Client not named · posted by Ladders → Dice']);
    }
  });

  it('the filter still finds a job by its posted salary', async () => {
    serve({ jobs: [job(1, { salary: '$177,000.00 - $284,000.00', salaryShort: '$177K/yr - $284K/yr' }), job(2, { salary: null, salaryShort: null })] });
    renderApp();
    fireEvent.change(await screen.findByLabelText('Filter'), { target: { value: '177,000' } });
    expect(screen.getAllByRole('article').map((a) => within(a).getByText(/^Co\d$/).textContent)).toEqual(['Co1']);
  });

  it('the filter finds a job by the short salary its card shows', async () => {
    serve({ jobs: [job(1, { salary: '$177,000.00 - $284,000.00', salaryShort: '$177K/yr - $284K/yr' }), job(2, { salary: null, salaryShort: null })] });
    renderApp();
    fireEvent.change(await screen.findByLabelText('Filter'), { target: { value: '177K' } });
    expect(screen.getAllByRole('article').map((a) => within(a).getByText(/^Co\d$/).textContent)).toEqual(['Co1']);
  });

  it('F2: filter finds a poster shown as the company by its poster names, and the card reads "posted by"', async () => {
    serve({ jobs: [job(1, { company: 'Ladders', companySource: 'poster', via: ['Ladders', 'Dice'] }), job(2)] });
    renderApp();
    const box = await screen.findByLabelText('Filter');
    for (const q of ['ladders', 'DICE']) {
      fireEvent.change(box, { target: { value: q } });
      expect(screen.getAllByRole('article').map((a) => within(a).getByText(/^posted by/).textContent)).toEqual(['posted by Ladders → Dice']);
    }
  });

  it('filter also matches location, work mode and salary case-insensitively', async () => {
    serve({ jobs: [job(1, { location: 'Berlin', workMode: 'Hybrid', salary: 'EUR 90k' }), job(2, { location: 'Lisbon', salary: null })] });
    renderApp();
    const box = await screen.findByLabelText('Filter');
    for (const q of ['berlin', 'HYBRID', 'eur 90K']) {
      fireEvent.change(box, { target: { value: q } });
      expect(screen.queryByText(/No jobs match/)).toBeNull();
      expect(screen.getAllByRole('article').map((a) => within(a).getByText(/^Co\d$/).textContent)).toEqual(['Co1']);
    }
  });

  it('the no-match notice is neutral, not the error colour', async () => {
    serve({ jobs: [job(1)] });
    renderApp();
    fireEvent.change(await screen.findByLabelText('Filter'), { target: { value: 'kotlin' } });
    const cls = screen.getByText(/No jobs match/).closest('[role=status]')?.className;
    expect(cls).toContain('bg-muted');
    expect(cls).not.toContain('bg-lo-soft');
  });

  it('Profile & settings opens the profile and marks it the current page (navigation, not a toggle); Inbox or Board returns', async () => {
    serve({ jobs: [job(1)] });
    renderApp();
    await screen.findByRole('tab', { name: 'Inbox 1' });
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Inbox 1', 'Applying 0', 'Board', 'Searches', 'Activity']);
    expect(profileButton().getAttribute('aria-current')).toBeNull();
    await goTo('Profile & settings');
    expect(await screen.findByRole('button', { name: 'Save preferences' })).toBeTruthy();
    expect(profileButton().getAttribute('aria-current')).toBe('page');
    expect(profileButton().hasAttribute('aria-pressed')).toBe(false);
    await goTo('Profile & settings'); // choosing it again stays on the page it names
    expect(profileButton().getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'Save preferences' })).toBeTruthy();
    for (const name of ['Board', 'Inbox 1']) {
      fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
      await waitFor(() => expect(screen.getByRole('tab', { name }).getAttribute('aria-selected')).toBe('true'));
      expect(profileButton().getAttribute('aria-current')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Save preferences' })).toBeNull();
      await goTo('Profile & settings');
    }
  });

  it('banners render above the empty screen when there are no live jobs', async () => {
    serve({ jobs: [job(1, { archived: true })], aiPaused: { kind: 'ai_auth', message: 'x' }, noProfile: true });
    renderApp();
    expect(await screen.findByText('No jobs yet')).toBeTruthy();
    expect(screen.getByText(/Claude is logged out/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set up profile' })).toBeTruthy();
  });

  it('banners are status regions', async () => {
    serve({ jobs: [job(1)], aiPaused: { kind: 'ai_auth', message: 'x' }, noProfile: true });
    renderApp();
    await screen.findByText(/Claude is logged out/);
    // Each banner is its own status region, not nested in another (the Inbox's screen-reader line is a separate one).
    const regions = [/Claude is logged out/, copy.fitNeedsProfile].map((text) => screen.getByText(text).closest('[role="status"]'));
    expect(regions.every(Boolean)).toBe(true);
    expect(new Set(regions).size).toBe(2);
    for (const r of regions) expect(r?.parentElement?.closest('[role="status"]')).toBeNull();
  });

  it('an open app toasts a job the waker brings back once; nothing toasts for one already woken at load, nor on later refetches', async () => {
    let jobs = [job(900, { company: 'Early', wokeAt: '2026-12-17T10:00:00.000Z' }), job(901, { company: 'Later' })];
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs, noProfile: false, rejected: [], line: 5 })));
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
    await screen.findByText('Early');
    expect(screen.queryByText(/is back in/)).toBeNull();
    jobs = [jobs[0], job(901, { company: 'Later', wokeAt: '2026-12-17T10:05:00.000Z' })];
    await act(async () => { await qc.refetchQueries({ queryKey: ['jobs'] }); });
    expect(await screen.findByText('Later is back in To decide.')).toBeTruthy();
    await act(async () => { await qc.refetchQueries({ queryKey: ['jobs'] }); });
    expect(screen.getAllByText(/is back in/)).toHaveLength(1);
  });

  it('the App asks again after a wake time, so a job the server wakes a moment late shows without the 30 s poll', async () => {
    const at = Date.now() + 300;
    const until = new Date(at).toISOString();
    server.use(http.get('*/api/jobs', () => { // the server wakes it 1.5 s late: the +1 s ask still sees it snoozed, the +2 s ask sees it woken
      const j = Date.now() < at + 1500 ? job(1, { company: 'Sleeper', status: 'snoozed', snoozedFrom: 'ingested', snoozeUntil: until }) : job(1, { company: 'Sleeper', wokeAt: until });
      return HttpResponse.json({ jobs: [j], noProfile: false, rejected: [], line: 5 });
    }));
    renderApp();
    expect(await screen.findByText('Sleeper is back in To decide.', {}, { timeout: 4000 })).toBeTruthy();
  }, 8000);

  it('an open panel on a snoozed job follows the list when the job wakes: the split button comes back, with no refresh', async () => {
    const snoozed = { status: 'snoozed' as const, snoozedFrom: 'applied' as const, snoozeUntil: '2026-12-17T10:30:00.000Z' };
    let now: Partial<JobSummary> = snoozed;
    let detailGets = 0;
    let score = 7;
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(1, { ...now, score })], noProfile: false, rejected: [], line: 5 })),
      http.get('*/api/jobs/1', () => { detailGets++; return HttpResponse.json(detail(1, now as never)); }),
    );
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
    fireEvent.click(within(await screen.findByRole('heading', { name: 'Snoozed' })).getByRole('button')); // the section starts folded
    fireEvent.click(await screen.findByRole('article'));
    const panel = await screen.findByRole('dialog');
    expect(await within(panel).findByRole('button', { name: 'Wake now' })).toBeTruthy();
    const before = detailGets;
    score = 8; // the list changes (so the check runs) but not the status
    await act(async () => { await qc.refetchQueries({ queryKey: ['jobs'] }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(detailGets).toBe(before); // the same status in both: no refetch of the detail
    now = { status: 'applied', wokeAt: '2026-12-17T10:30:00.000Z' };
    await act(async () => { await qc.refetchQueries({ queryKey: ['jobs'] }); });
    expect(await within(panel).findByRole('button', { name: 'Snooze for 1 day' })).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: 'Wake now' })).toBeNull();
  });

  describe('with To decide cards under the open panel (they carry the same snooze marks)', () => {
    let st: 'ingested' | 'snoozed';
    const open = async () => {
      st = 'ingested';
      server.use(
        http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(1, { status: st, score: 9 }), job(2, { score: 8 })], noProfile: false, rejected: [], line: 5 })),
        http.get('*/api/jobs/1', () => HttpResponse.json(detail(1, { status: st }))),
        http.patch('*/api/jobs/1/status', () => { st = 'snoozed'; return HttpResponse.json({ eventId: 5 }); }),
        http.post('*/api/jobs/1/status/undo', () => { st = 'ingested'; return HttpResponse.json(detail(1)); }),
      );
      renderApp();
      fireEvent.click((await screen.findAllByRole('article'))[0]);
      const panel = await screen.findByRole('dialog');
      await within(panel).findByRole('button', { name: 'Snooze for 1 day' });
      return panel;
    };

    it('snoozing from the panel and undoing it refocuses the panel\'s clock, not the first card\'s', async () => {
      const panel = await open();
      fireEvent.click(within(panel).getByRole('button', { name: 'Snooze for 1 day' }));
      const change = await within(panel).findByRole('button', { name: 'Change…' });
      await waitFor(() => expect(document.activeElement).toBe(change));
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      const clock = await within(panel).findByRole('button', { name: 'Snooze for 1 day' });
      await waitFor(() => expect(document.activeElement).toBe(clock));
    });

    it('cancelling Specify from the panel\'s chevron returns focus to that chevron, not a card\'s', async () => {
      const panel = await open();
      const chevron = within(panel).getByRole('button', { name: 'Choose snooze time' });
      fireEvent.pointerDown(chevron, { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Specify a date…' }));
      fireEvent.click(within(await screen.findByRole('dialog', { name: /^Snooze .* until$/ })).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(document.activeElement).toBe(chevron));
    });
  });

  it('a move made from the open panel does not refetch its detail while the move is still out', async () => {
    let detailGets = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => { release = r; });
    let patched = 0;
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(1)], noProfile: false, rejected: [], line: 5 })),
      http.get('*/api/jobs/1', () => { detailGets++; return HttpResponse.json(detail(1)); }),
      http.patch('*/api/jobs/1/status', async () => { patched++; await held; return HttpResponse.json({}); }),
    );
    renderApp();
    fireEvent.click(await screen.findByRole('article'));
    const panel = await screen.findByRole('dialog');
    await within(panel).findByRole('button', { name: 'Snooze for 1 day' });
    const before = detailGets;
    fireEvent.click(within(panel).getByRole('button', { name: 'Snooze for 1 day' }));
    await waitFor(() => expect(patched).toBe(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    expect(detailGets).toBe(before); // still out: the shown list already says applied, the detail does not chase it
    release();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  });

  it('a failed background refetch keeps the jobs on screen', async () => {
    let down = false;
    server.use(http.get('*/api/jobs', () => (down ? new HttpResponse(null, { status: 500 }) : HttpResponse.json({ jobs: [job(1)], noProfile: false, rejected: [], line: 5 }))));
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
    await screen.findByText('Co1');
    down = true;
    await qc.refetchQueries({ queryKey: ['jobs'] });
    expect(qc.getQueryState(['jobs'])?.status).toBe('error');
    expect(screen.queryByText("Can't reach the job hunt server")).toBeNull();
    expect(screen.getByText('Co1')).toBeTruthy();
  });

  it('clicking an Inbox row opens the detail sheet; Close dismisses it', async () => {
    serve({ jobs: [job(1)] });
    server.use(http.get('*/api/jobs/1', () => HttpResponse.json({ ...job(1), notes: '', parse: null, companyResearch: null, scoreDetail: null, yourScores: {}, rounds: [], timeline: [], noProfile: false })));
    renderApp();
    fireEvent.click(await screen.findByRole('article'));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('See what the scorer learned closes the panel, opens Profile and focuses its learning heading', async () => {
    serve({ jobs: [job(1)] });
    const learning = { kind: 'adjusted', items: [{ criterion: 'pay', net: -1, because: 'base over equity' }], before: 5, after: 4, deletedShaped: false, dropped: null };
    server.use(http.get('*/api/jobs/1', () => HttpResponse.json({ ...job(1), notes: '', parse: null, companyResearch: null, scoreDetail: { score: 4, rationale: 'Fits.', strengths: [], gaps: [], dealbreakersHit: [] }, yourScores: {}, rounds: [], timeline: [], noProfile: false, learning })));
    const scroll = vi.fn();
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      renderApp();
      fireEvent.click(await screen.findByRole('article'));
      fireEvent.click(await screen.findByRole('button', { name: copy.learning.seeLearned }));
      const heading = await screen.findByRole('heading', { name: copy.learning.title });
      await waitFor(() => expect(document.activeElement).toBe(heading));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(scroll.mock.contexts).toContain(heading);
    } finally { Element.prototype.scrollIntoView = orig; }
  });

  it('onRule shows the Profile tab and focuses #rule-7', async () => {
    const rule = { id: 7, text: 'no C# roles', why: null, support: 3, movedBack: 1, min: 2, deleted: false };
    serve({ jobs: [job(1, { status: 'done', outcome: 'Abandoned', score: 3 })], rejected: [{ ...entry(1), rule }] });
    const learning = { ...noLearning, rated: 6, lessons: 6, comments: 3, dealbreakers: [{ id: 7, text: 'no C# roles', state: 'rejecting', on: true, support: 3, moveBacks: 1, block: null, blockWhy: null, conflictWith: null, sources: [] }] };
    server.use(http.get('*/api/learning', () => HttpResponse.json(learning)));
    const scroll = vi.fn();
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      renderApp();
      fireEvent.click(await screen.findByRole('button', { name: 'no C# roles' }));
      const li = await waitFor(() => { const el = document.getElementById('rule-7'); if (!el) throw new Error('no row'); return el; });
      await waitFor(() => expect(document.activeElement).toBe(li));
      expect(scroll.mock.calls[scroll.mock.contexts.indexOf(li)]).toEqual([{ block: 'center' }]);
      expect(li.hasAttribute('data-flash')).toBe(true);
    } finally { Element.prototype.scrollIntoView = orig; }
  });

  // Opens a job, presses See what the scorer learned, and holds the panel's exit animation until `then` ends it.
  const seeLearnedWithHeldPanel = async (then: (panel: HTMLElement, heading: HTMLElement) => Promise<void>) => {
    serve({ jobs: [job(1)] });
    const learning = { kind: 'below', rated: 3, deletedGone: null };
    server.use(http.get('*/api/jobs/1', () => HttpResponse.json({ ...job(1), notes: '', parse: null, companyResearch: null, scoreDetail: { score: 7, rationale: 'Fits.', strengths: [], gaps: [], dealbreakersHit: [] }, yourScores: {}, rounds: [], timeline: [], noProfile: false, learning })));
    // jsdom draws no animation, so the panel would go at once: give it an exit animation that ends only when the test says so.
    const real = window.getComputedStyle;
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el, p) => {
      if (!(el instanceof HTMLElement) || el.getAttribute('role') !== 'dialog') return real(el, p);
      return { display: 'flex', get animationName() { return el.dataset.state === 'closed' ? 'exit' : 'enter'; } } as CSSStyleDeclaration;
    });
    vi.stubGlobal('CSS', { escape: (x: string) => x }); // Radix's animation end reads it; jsdom has none
    try {
      renderApp();
      fireEvent.click(await screen.findByRole('article'));
      fireEvent.click(await screen.findByRole('button', { name: copy.learning.seeLearned }));
      // The open panel hides the page from the accessibility tree, so the heading is found by its place.
      const heading = await waitFor(() => document.querySelector('#learning h2') as HTMLElement);
      await act(() => new Promise((r) => setTimeout(r, 100)));
      const panel = document.querySelector('[role="dialog"]') as HTMLElement;
      expect(panel).toBeTruthy();
      expect(document.activeElement).not.toBe(heading);
      await then(panel, heading);
    } finally { spy.mockRestore(); vi.unstubAllGlobals(); }
  };

  it('See what the scorer learned waits for the panel to finish closing before it focuses the heading', () =>
    seeLearnedWithHeldPanel(async (panel, heading) => {
      fireEvent(panel, Object.assign(new Event('animationend'), { animationName: 'exit' }));
      await waitFor(() => expect(document.activeElement).toBe(heading));
    }));

  it('a panel still closing after 2 s does not get its focus moved later', async () => {
    await seeLearnedWithHeldPanel(async (panel, heading) => {
      await act(() => new Promise((r) => setTimeout(r, 2100)));
      fireEvent(panel, Object.assign(new Event('animationend'), { animationName: 'exit' }));
      await act(() => new Promise((r) => setTimeout(r, 100)));
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(document.activeElement).not.toBe(heading);
    });
  }, 10_000);

  it('See what the scorer learned from a job opened on Settings > Integrations lands on the Profile sub-tab and its heading', async () => {
    serve({ jobs: [job(1)] });
    const learning = { kind: 'below', rated: 3, deletedGone: null };
    server.use(
      http.get('*/api/jobs/1', () => HttpResponse.json({ ...job(1), notes: '', parse: null, companyResearch: null, scoreDetail: { score: 7, rationale: 'Fits.', strengths: [], gaps: [], dealbreakersHit: [] }, yourScores: {}, rounds: [], timeline: [], noProfile: false, learning })),
      http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: null, profile: null, task: null, view: 'none' } })),
      http.post('*/api/jobs', () => HttpResponse.json({ created: [], new: [], duplicates: [{ url: 'https://x.test/1', id: 1, status: 'ingested' }], archived: [], invalid: [], repeatedInBatch: [] })),
    );
    renderApp();
    await goTo('Profile & settings');
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Integrations' }), { button: 0 });
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Integrations' }).getAttribute('aria-selected')).toBe('true'));
    // Add jobs is the one way to open a job while Settings shows: Open on a link already on the board.
    fireEvent.click(screen.getByRole('button', { name: 'Add jobs' }));
    fireEvent.change(await screen.findByLabelText('Job links'), { target: { value: 'https://x.test/1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    fireEvent.click(await screen.findByRole('button', { name: copy.learning.seeLearned }));
    const heading = await screen.findByRole('heading', { name: copy.learning.title });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByRole('tab', { name: 'Profile' }).getAttribute('aria-selected')).toBe('true');
  });

  it('Settings opens on its Profile sub-tab each time you come back to it', async () => {
    serve({ jobs: [job(1)] });
    integrations();
    renderApp();
    await goTo('Profile & settings');
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Integrations' }), { button: 0 });
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Integrations' }).getAttribute('aria-selected')).toBe('true'));
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^Inbox/ }), { button: 0 });
    await goTo('Profile & settings');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Profile' }).getAttribute('aria-selected')).toBe('true'));
  });

  describe('profile menu', () => {
    const selected = (name: string) => screen.getByRole('tab', { name }).getAttribute('aria-selected');

    it('Integrations in the menu opens Settings on its Integrations sub-tab', async () => {
      serve({ jobs: [job(1)] });
      integrations();
      renderApp();
      await goTo('Integrations');
      await waitFor(() => expect(selected('Integrations')).toBe('true'));
      expect(profileButton().getAttribute('aria-current')).toBe('page');
    });

    it('Profile & settings in the menu brings Settings back to its Profile sub-tab from Integrations', async () => {
      serve({ jobs: [job(1)] });
      integrations();
      renderApp();
      await goTo('Integrations');
      await waitFor(() => expect(selected('Integrations')).toBe('true'));
      await goTo('Profile & settings');
      await waitFor(() => expect(selected('Profile')).toBe('true'));
    });

    it('a saved name shows its initial on the avatar', async () => {
      server.use(http.get('*/api/profile', () => HttpResponse.json({ name: 'Ada', preferences: {}, resumeFile: null, resumeImportedAt: null, version: 1, staleCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false } })));
      serve({ jobs: [job(1)] });
      renderApp();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Profile menu, Ada' }).textContent).toBe('A'));
    });

    it('a profile answer without a name keeps the person icon', async () => {
      serve({ jobs: [job(1)] });
      renderApp();
      await screen.findByRole('tab', { name: 'Inbox 1' });
      await waitFor(() => expect(qc.getQueryState(['profile'])?.status).toBe('success'));
      expect(profileButton().getAttribute('aria-label')).toBe('Profile menu');
      expect(profileButton().textContent).toBe('');
    });
  });

  it('zero jobs: Profile tab still renders the profile, not the empty screen', async () => {
    serve({ jobs: [] });
    renderApp();
    await screen.findByText('No jobs yet');
    fireEvent.click(screen.getByRole('button', { name: 'Set up your profile first' }));
    expect(await screen.findByLabelText('Minimum base salary')).toBeTruthy();
    expect(screen.queryByText('No jobs yet')).toBeNull();
  });

  it('I applied shows an Undo toast; Undo PATCHes ingested and the row comes back to the Inbox', async () => {
    const jobs = [job(1, { company: 'Acme' }), job(2)];
    const patches: unknown[] = [];
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs, noProfile: false, rejected: [], line: 5 })),
      http.patch('*/api/jobs/1/status', async ({ request }) => {
        const b = (await request.json()) as { status: JobSummary['status'] };
        patches.push(b);
        jobs[0] = { ...jobs[0], status: b.status };
        return HttpResponse.json({});
      }),
    );
    renderApp();
    const row = await screen.findByText('Acme');
    fireEvent.click(within(row.closest('article') as HTMLElement).getByRole('button', { name: 'I applied' }));
    expect(await screen.findByText('Moved Acme to Applied.')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Inbox 1' })).toBeTruthy());
    expect(screen.queryByText('Acme')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(patches).toEqual([{ status: 'applied', from: 'ingested', today: localDay() }, { status: 'ingested' }]));
    expect(await screen.findByText('Acme')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Inbox 2' })).toBeTruthy());
  });

  it('the other job\'s name link in the detail panel switches the panel to the other job', async () => {
    const jobs = [job(1, { company: 'Acme' }), job(2, { status: 'initialized', score: null, company: 'Acme copy', duplicateOf: { id: 1, company: 'Acme', companySource: 'post', via: [], url: 'https://x.com/1', status: 'ingested', archived: false, title: 'Engineer', history: [] } })];
    serve({ jobs });
    server.use(http.get('*/api/jobs/:id', ({ params }) => {
      const j = jobs.find((x) => x.id === Number(params.id));
      return HttpResponse.json({ ...j, parse: null, companyResearch: null, scoreDetail: null, yourScores: {}, rounds: [], timeline: [], noProfile: false, notes: '', profileVersion: null, scoredAt: null });
    }));
    renderApp();
    fireEvent.click((await screen.findByText('Acme copy')).closest('article') as HTMLElement);
    const sheet = await screen.findByRole('dialog');
    await within(sheet).findByText('Acme copy');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Acme - Engineer' }));
    expect(await within(screen.getByRole('dialog')).findByText('Acme')).toBeTruthy();
  });

  it('a filter hiding every inbox job shows the banner, not "Inbox clear"', async () => {
    serve({ jobs: [job(1), job(2, { status: 'applied', company: 'Zed' })] });
    renderApp();
    fireEvent.change(await screen.findByLabelText('Filter'), { target: { value: 'zed' } });
    expect(screen.getByText(/No jobs match "zed"/)).toBeTruthy();
    expect(screen.queryByText('Inbox clear')).toBeNull();
  });

  it('I10: jobs rejected automatically are Done, never counted in the Inbox tab', async () => {
    serve({ jobs: [job(1), job(2, { status: 'done' }), job(3, { status: 'done' })], rejected: [entry(2), entry(3)] });
    renderApp();
    expect(await screen.findByRole('tab', { name: 'Inbox 1' })).toBeTruthy();
    expect(screen.getByText('2 moved to Done')).toBeTruthy();
  });

  it('no research-refresh note anywhere, even for a job dismissed after a refresh', async () => {
    serve({ jobs: [job(1), job(2, { status: 'done', company: 'Zed' })], rejected: [entry(2, true)] });
    renderApp();
    await screen.findByText('1 moved to Done');
    expect(document.body.textContent).not.toMatch(/research refresh lowered/);
  });

  // As on the Board, a filter applies to everything listed, and "Inbox clear" or the 0-rejected copy never shows under it.
  it('a filter with no match in any section shows the banner alone, even with no inbox jobs at all', async () => {
    serve({ jobs: [job(1, { status: 'applied', company: 'Acme' }), job(2, { status: 'done', company: 'Zed' })], line: 6 });
    renderApp();
    expect(await screen.findByText('Inbox clear')).toBeTruthy(); // unfiltered, the empty Inbox is clear
    expect(screen.getByText(copy.rejected.lowEmpty(6))).toBeTruthy();
    const box = screen.getByLabelText('Filter');
    for (const q of ['zzzz', 'acme', 'zed']) {
      fireEvent.change(box, { target: { value: q } });
      expect(screen.getByText(`No jobs match "${q}".`, { exact: false })).toBeTruthy();
      expect(screen.queryByRole('navigation', { name: 'Inbox sections' })).toBeNull();
      expect(screen.queryByText('Inbox clear')).toBeNull();
      expect(screen.queryByText(copy.rejected.lowEmpty(6))).toBeNull();
    }
  });

  it('a filter matching no inbox job still shows the rejected jobs and Up next items it matches, without the banner or "Inbox clear"', async () => {
    const today = localDay();
    serve({ jobs: [job(1), job(2, { status: 'done', company: 'Stripe', techs: ['Payments'] }), job(3, { status: 'applied', company: 'Trase', title: 'Forward Engineer', followUpOn: today })], rejected: [entry(2)] });
    renderApp();
    await screen.findByText('1 moved to Done');
    const box = screen.getByLabelText('Filter');
    fireEvent.change(box, { target: { value: 'payments' } });
    expect(screen.getByText('1 moved to Done')).toBeTruthy();
    expect(screen.queryByRole('region', { name: /Up next/ })).toBeNull();
    fireEvent.change(box, { target: { value: 'forward' } });
    expect(screen.getByRole('region', { name: 'Up next' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: copy.rejected.title })).toBeNull();
    for (const q of ['payments', 'forward']) {
      fireEvent.change(box, { target: { value: q } });
      expect(screen.queryByText(/No jobs match/)).toBeNull();
      expect(screen.queryByText('Inbox clear')).toBeNull();
    }
  });

  it('a filter counts only the rejected jobs it matches; an archived or unlisted job never counts', async () => {
    serve({ jobs: [job(1, { company: 'Acme' }), job(2, { status: 'done', company: 'Zed' }), job(3, { status: 'done', company: 'Acme two' }), job(4, { status: 'done', company: 'Acme old', archived: true })], rejected: [entry(2), entry(3), entry(4), entry(99)] });
    renderApp();
    expect(await screen.findByText('2 moved to Done')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filter'), { target: { value: 'acme' } });
    expect(screen.getByText('1 moved to Done')).toBeTruthy();
    const rail = within(screen.getByRole('navigation', { name: 'Inbox sections' }));
    expect(rail.getByText(copy.rejected.title).nextSibling?.textContent).toBe('1');
  });

  it('Add jobs opens the dialog from the empty screen (Board tab); adding switches to Inbox', async () => {
    serve({ jobs: [] });
    server.use(http.post('*/api/jobs', () => HttpResponse.json({ created: [{ url: 'https://a.test/1', id: 1 }], new: ['https://a.test/1'], duplicates: [], archived: [], invalid: [], repeatedInBatch: [] })));
    renderApp();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Board' }), { button: 0 });
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Board' }).getAttribute('aria-selected')).toBe('true'));
    const empty = (await screen.findByText('No jobs yet')).parentElement as HTMLElement;
    fireEvent.click(within(empty).getByRole('button', { name: 'Add jobs' }));
    fireEvent.change(await screen.findByLabelText('Job links'), { target: { value: 'https://a.test/1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add 1 new job' }));
    await waitFor(() => expect(screen.queryByLabelText('Job links')).toBeNull());
    expect(screen.getByRole('tab', { name: /^Inbox/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('adding from the Board tab switches to Inbox and resets the text', async () => {
    serve({ jobs: [job(1)] });
    server.use(http.post('*/api/jobs', () => HttpResponse.json({ created: [], new: ['https://a.test/1'], duplicates: [], archived: [], invalid: [], repeatedInBatch: [] })));
    renderApp();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Board' }), { button: 0 });
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Board' }).getAttribute('aria-selected')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Add jobs' }));
    fireEvent.change(await screen.findByLabelText('Job links'), { target: { value: 'https://a.test/1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add 1 new job' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Inbox/ }).getAttribute('aria-selected')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Add jobs' }));
    expect((await screen.findByLabelText('Job links') as HTMLTextAreaElement).value).toBe('');
  });

  describe('Enter by hand', () => {
    const hand = () => fireEvent.mouseDown(screen.getByRole('tab', { name: 'Enter by hand' }), { button: 0 });
    const company = () => screen.getByLabelText('Company') as HTMLInputElement;
    const openAdd = async () => fireEvent.click(await screen.findByRole('button', { name: 'Add jobs' }));
    const activeRow = (id: number) => document.querySelector(`[role="tabpanel"][data-state="active"] article[data-job-id="${id}"]`);
    let jobs: JobSummary[];
    let viewed: number;
    let saved: boolean, listsSinceSave: number;
    // Lists asked for after the save: the first `listsFrom - 1` of them lack the new job (as a refetch racing the save would). Lists before the save are not counted: how many the page makes at load is its own business.
    const serveSave = (listsFrom = 2) => {
      jobs = [job(1, { score: 9 })];
      viewed = 0;
      saved = false;
      listsSinceSave = 0;
      server.use(
        http.get('*/api/jobs', () => HttpResponse.json({ jobs: saved && ++listsSinceSave >= listsFrom - 1 ? jobs : jobs.filter((j) => j.id !== 99), noProfile: false, rejected: [], line: 5 })),
        http.post('*/api/jobs/manual', () => { saved = true; jobs = [...jobs, job(99, { company: 'Acme', title: 'Hand Engineer', byHand: true, isNew: true, score: null, url: '' })]; return HttpResponse.json({ created: { id: 99 } }, { status: 201 }); }),
        http.post('*/api/jobs/viewed', () => { viewed++; return HttpResponse.json({}); }),
      );
    };
    const saveAcme = async () => {
      await openAdd();
      hand();
      fireEvent.change(company(), { target: { value: 'Acme' } });
      fireEvent.change(screen.getByLabelText('Job title'), { target: { value: 'Hand Engineer' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save job' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    };
    const frames = (n: number) => act(() => new Promise((r) => setTimeout(r, n * 20)));

    it('the typed draft survives a tab switch and Esc; Cancel drops it (I15)', async () => {
      serve({ jobs: [job(1)] });
      renderApp();
      await openAdd();
      hand();
      fireEvent.change(company(), { target: { value: 'Typed Co' } });
      fireEvent.mouseDown(screen.getByRole('tab', { name: 'Paste links' }), { button: 0 });
      hand();
      expect(company().value).toBe('Typed Co');
      fireEvent.keyDown(company(), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await openAdd();
      expect(screen.getByRole('tab', { name: 'Enter by hand' }).getAttribute('aria-selected')).toBe('true');
      expect(company().value).toBe('Typed Co');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await openAdd();
      expect(screen.getByRole('tab', { name: 'Paste links' }).getAttribute('aria-selected')).toBe('true');
      hand();
      expect(company().value).toBe('');
    });

    it('Open it on a duplicate opens that job and keeps the draft', async () => {
      serve({ jobs: [job(1)] });
      server.use(
        http.post('*/api/jobs/manual', () => HttpResponse.json({ duplicate: job(1), sameLink: false }, { status: 201 })),
        http.get('*/api/jobs/1', () => HttpResponse.json({ ...job(1), notes: '', parse: null, companyResearch: null, scoreDetail: null, yourScores: {}, rounds: [], timeline: [], noProfile: false })),
        http.get('*/api/jobs/1/runs', () => HttpResponse.json([])),
        http.post('*/api/jobs/viewed', () => HttpResponse.json({})),
      );
      renderApp();
      await openAdd();
      hand();
      fireEvent.change(company(), { target: { value: 'Co1' } });
      fireEvent.change(screen.getByLabelText('Job title'), { target: { value: 'Engineer' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save job' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Open it' }));
      await waitFor(() => expect(screen.queryByLabelText('Company')).toBeNull());
      fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
      await openAdd();
      expect(company().value).toBe('Co1');
    });

    it('after a save the new Inbox row has focus and stays focused; the job is not opened, so it stays new (R9, I16)', async () => {
      serveSave();
      renderApp();
      await screen.findByRole('tab', { name: 'Inbox 1' });
      const scroll = vi.fn();
      const orig = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = scroll; // jsdom has no layout, so it has none to stub
      try {
        const opener = screen.getByRole('button', { name: 'Add jobs' });
        opener.focus();
        await saveAcme();
        await waitFor(() => expect(document.activeElement).toBe(activeRow(99)));
        expect(scroll).toHaveBeenCalledTimes(1);
        expect(scroll.mock.instances[0]).toBe(activeRow(99));
        expect(scroll).toHaveBeenCalledWith({ block: 'center' });
      } finally { Element.prototype.scrollIntoView = orig; }
      await frames(5); // Radix hands focus back to Add jobs after closing unless told not to
      expect(document.activeElement).toBe(activeRow(99));
      expect(screen.getByRole('tab', { name: /^Inbox/ }).getAttribute('aria-selected')).toBe('true');
      expect(viewed).toBe(0);
      expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
      await openAdd(); // the saved draft is gone
      expect(screen.getByRole('tab', { name: 'Paste links' }).getAttribute('aria-selected')).toBe('true');
      hand();
      expect(company().value).toBe('');
    });

    it('adding pasted links keeps a typed hand draft', async () => {
      serve({ jobs: [job(1)] });
      server.use(http.post('*/api/jobs', () => HttpResponse.json({ created: [], new: ['https://a.test/1'], duplicates: [], archived: [], invalid: [], repeatedInBatch: [] })));
      renderApp();
      await openAdd();
      hand();
      fireEvent.change(company(), { target: { value: 'Typed Co' } });
      fireEvent.mouseDown(screen.getByRole('tab', { name: 'Paste links' }), { button: 0 });
      fireEvent.change(screen.getByLabelText('Job links'), { target: { value: 'https://a.test/1' } });
      fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Add 1 new job' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await openAdd();
      expect(company().value).toBe('Typed Co');
    });

    it('saving from the Board switches to the Inbox and focuses the row once it renders', async () => {
      serveSave();
      renderApp();
      fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Board' }), { button: 0 });
      await waitFor(() => expect(screen.getByRole('tab', { name: 'Board' }).getAttribute('aria-selected')).toBe('true'));
      await saveAcme();
      expect(screen.getByRole('tab', { name: /^Inbox/ }).getAttribute('aria-selected')).toBe('true');
      await waitFor(() => expect(document.activeElement).toBe(activeRow(99)));
      expect(viewed).toBe(0);
    });

    it('keeps looking for the row, frame by frame, until a later list holds it', async () => {
      serveSave(3); // the refetch right after the save still lacks the job
      renderApp();
      await saveAcme();
      await frames(3);
      expect(activeRow(99)).toBeNull();
      act(() => { window.dispatchEvent(new Event('focus')); }); // refetch on window focus
      await waitFor(() => expect(document.activeElement).toBe(activeRow(99)));
    });

    it('stops looking after about a second, so a row a filter hid does not take focus when the filter is cleared', async () => {
      serveSave();
      renderApp();
      await screen.findByRole('tab', { name: 'Inbox 1' });
      fireEvent.change(screen.getByLabelText('Filter'), { target: { value: 'Co1' } });
      await saveAcme();
      await frames(80);
      fireEvent.change(screen.getByLabelText('Filter'), { target: { value: '' } });
      await waitFor(() => expect(activeRow(99)).toBeTruthy());
      await frames(5);
      expect(document.activeElement).not.toBe(activeRow(99));
    });
  });

  it('Open on a duplicate row selects that job and closes the dialog', async () => {
    serve({ jobs: [job(1)] });
    server.use(
      http.post('*/api/jobs', () => HttpResponse.json({ created: [], new: [], duplicates: [{ url: 'https://x.test/1', id: 1, status: 'ingested' }], archived: [], invalid: [], repeatedInBatch: [] })),
      http.get('*/api/jobs/1', () => HttpResponse.json({ ...job(1), notes: '', parse: null, companyResearch: null, scoreDetail: null, yourScores: {}, rounds: [], timeline: [], noProfile: false })),
    );
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Add jobs' }));
    fireEvent.change(await screen.findByLabelText('Job links'), { target: { value: 'https://x.test/1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await waitFor(() => expect(screen.queryByLabelText('Job links')).toBeNull());
    expect(await screen.findByRole('button', { name: 'Close' })).toBeTruthy();
  });

  describe('Apply for me off', () => {
    const AT = '2026-11-28T10:47:00.000Z';
    const run = (id: number, o: object = {}) => ({ id, jobId: id, company: `Co${id}`, title: 'Engineer', score: 7, state: 'queued', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: AT, endedAt: null, jobBack: false, ...o });
    const read = (o: object = {}) => server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: false, needsYou: 0, ...o })));
    const tabs = () => screen.getAllByRole('tab').map((t) => t.textContent);

    it('hides the Applying tab and its badge; on, the tab is there', async () => {
      serve({ jobs: [job(1)] });
      read();
      renderApp();
      await screen.findByRole('tab', { name: 'Inbox 1' });
      await waitFor(() => expect(tabs()).toEqual(['Inbox 1', 'Board', 'Searches', 'Activity']));
      cleanup();
      server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })));
      renderApp();
      expect(await screen.findByRole('tab', { name: /^Applying/ })).toBeTruthy();
    });

    it('a run at "Did it go through?" keeps the Applying tab with its needs-you badge, its page lists only that run, and Show opens its answer card', async () => {
      serve({ jobs: [job(1)] });
      read({ needsYou: 1, finished: [run(5, { state: 'confirm', endedAt: AT }), run(6, { state: 'submitted', endedAt: AT })] });
      server.use(
        http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
        http.get('*/api/apply/runs/:id', ({ params }) => HttpResponse.json({ ...run(Number(params.id), { state: 'confirm', endedAt: AT }), control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, appliedBefore: null, savedResume: null })),
      );
      renderApp();
      const tab = await screen.findByRole('tab', { name: 'Applying 1, 1 needs you' });
      fireEvent.mouseDown(tab, { button: 0 });
      expect(await screen.findByText('Co5')).toBeTruthy();
      expect(screen.queryByText('Co6')).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Now' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Show' }));
      expect(await screen.findByRole('button', { name: 'Yes, it was sent' })).toBeTruthy();
      expect(screen.getByRole('tab', { name: '🌐 Apply: Co5' })).toBeTruthy();
    });

    it('a link to the Applying tab is not left before the apply read lands: on, it stays', async () => {
      window.history.replaceState(null, '', '/?tab=applying');
      serve({ jobs: [job(1)] });
      server.use(http.get('*/api/apply', async () => { await new Promise((r) => setTimeout(r, 150)); return HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 }); }));
      render(<QueryClientProvider client={testQueryClient(false)}><App /></QueryClientProvider>); // no seeded read: unknown until it lands
      await screen.findByRole('tab', { name: 'Inbox 1' });
      await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
      expect(window.location.search).toBe('?tab=applying'); // not moved to the Inbox meanwhile
      expect((await screen.findByRole('tab', { name: /^Applying/ })).getAttribute('aria-selected')).toBe('true');
    });

    it('a failed first read on the Applying tab keeps the tab and the link, says so with Retry, and Retry brings the page', async () => {
      window.history.replaceState(null, '', '/?tab=applying');
      serve({ jobs: [job(1)] });
      let down = true;
      server.use(http.get('*/api/apply', () => (down ? new HttpResponse(null, { status: 503 }) : HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 }))));
      render(<QueryClientProvider client={testQueryClient(false)}><App /></QueryClientProvider>);
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Could not load Apply for me');
      expect((screen.getByRole('tab', { name: 'Applying' })).getAttribute('aria-selected')).toBe('true'); // no count: it is not known
      expect(window.location.search).toBe('?tab=applying');
      down = false;
      fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
      expect(await screen.findByText('Nothing to apply for')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('tab', { name: 'Applying 0' }).getAttribute('aria-selected')).toBe('true'); // a loaded 0 shows
    });

    it('while the first read is loading, the Applying tab stays on a link to it; off elsewhere the tab is not drawn until the read says on', async () => {
      window.history.replaceState(null, '', '/?tab=applying');
      serve({ jobs: [job(1)] });
      server.use(http.get('*/api/apply', async () => { await new Promise((r) => setTimeout(r, 300)); return HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 }); }));
      render(<QueryClientProvider client={testQueryClient(false)}><App /></QueryClientProvider>);
      await screen.findByRole('tab', { name: 'Inbox 1' });
      expect(screen.getByRole('tab', { name: 'Applying' }).getAttribute('aria-selected')).toBe('true'); // read still out
      expect(screen.getByRole('tab', { name: 'Applying' }).childElementCount).toBe(0); // no empty badge either
      expect(window.location.search).toBe('?tab=applying');
      cleanup();
      window.history.replaceState(null, '', '/');
      render(<QueryClientProvider client={testQueryClient(false)}><App /></QueryClientProvider>);
      await screen.findByRole('tab', { name: 'Inbox 1' });
      expect(screen.queryByRole('tab', { name: /^Applying/ })).toBeNull(); // unknown, not on the Applying tab: still hidden
    });

    it('the badge counts only the runs the page lists: a stopped keep-open run in now is not one', async () => {
      serve({ jobs: [job(1)] });
      read({ needsYou: 2, now: run(8, { state: 'stopped' }), finished: [run(5, { state: 'confirm', endedAt: AT })] });
      renderApp();
      expect(await screen.findByRole('tab', { name: 'Applying 1, 1 needs you' })).toBeTruthy();
    });

    it('answering the last run at "Did it go through?" leaves the empty Applying tab for the Inbox', async () => {
      serve({ jobs: [job(1)] });
      let answered = false;
      server.use(
        http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: answered ? [] : [run(5, { state: 'confirm', endedAt: AT })], paused: false, enabled: false, needsYou: answered ? 0 : 1 })),
        http.post('*/api/apply/runs/:id/confirm', () => { answered = true; return new HttpResponse(null, { status: 204 }); }),
      );
      renderApp();
      fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Applying 1, 1 needs you' }), { button: 0 });
      fireEvent.click(await screen.findByRole('button', { name: 'Yes' }));
      const inbox = await screen.findByRole('tab', { name: 'Inbox 1' });
      await waitFor(() => expect(inbox.getAttribute('aria-selected')).toBe('true'));
      expect(screen.queryByRole('tab', { name: /^Applying/ })).toBeNull();
      expect(document.querySelector('article[data-job-id="1"]')).toBeTruthy();
    });

    it('a run tab in the side panel is not drawn while off, unless that run waits at "Did it go through?"', async () => {
      window.history.replaceState(null, '', '/?run=7');
      serve({ jobs: [job(1)] });
      server.use(
        http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
        http.get('*/api/apply/runs/:id', ({ params }) => HttpResponse.json({ ...run(Number(params.id), { state: 'stopped', jobId: 1, company: 'Co1', endedAt: AT }), control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, appliedBefore: null, savedResume: null })),
      );
      read();
      renderApp();
      await screen.findByRole('tab', { name: 'Inbox 1' });
      await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
      expect(screen.queryByRole('tab', { name: '🌐 Apply: Co1' })).toBeNull();
      expect(screen.queryByRole('complementary', { name: 'Apply for me' })).toBeNull();
      expect(document.querySelector('header')?.parentElement?.className).not.toContain('max-[900px]:hidden'); // the hidden run tab does not take the phone screen from the app
      cleanup();
      window.history.replaceState(null, '', '/?run=7'); // the first render, off, replaced the run link away
      read({ finished: [run(7, { state: 'confirm', jobId: 1, company: 'Co1', endedAt: AT })], needsYou: 1 });
      server.use(http.get('*/api/apply/runs/:id', ({ params }) => HttpResponse.json({ ...run(Number(params.id), { state: 'confirm', jobId: 1, company: 'Co1', endedAt: AT }), control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, appliedBefore: null, savedResume: null })));
      renderApp();
      expect(await screen.findByRole('tab', { name: '🌐 Apply: Co1' })).toBeTruthy();
    });

    it('an expanded run left open when it goes off neither fills the screen nor hides the app', async () => {
      window.history.replaceState(null, '', '/?run=7');
      serve({ jobs: [job(1)] });
      const body = (id: number) => ({ ...run(id, { state: 'stopped', jobId: 1, company: 'Co1', endedAt: AT }), control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, appliedBefore: null, savedResume: null });
      server.use(http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })), http.get('*/api/apply/runs/:id', ({ params }) => HttpResponse.json(body(Number(params.id)))));
      renderApp(); // seeded on, and the default read says on
      fireEvent.click(await screen.findByRole('button', { name: 'Expand' }));
      const shell = () => document.querySelector('header')?.parentElement as HTMLElement;
      await waitFor(() => expect(shell().className).toMatch(/(^|\s)hidden(\s|$)/)); // on: the run fills the screen
      read();
      await act(async () => { await qc.invalidateQueries({ queryKey: ['apply'] }); });
      await waitFor(() => expect(screen.queryByLabelText('Run screen')).toBeNull());
      expect(shell().className).not.toMatch(/(^|\s)hidden(\s|$)/);
    });
  });
});
