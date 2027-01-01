import { QueryClientProvider } from '@tanstack/react-query';
import { detail, noLearning, openProfileMenu, skillsData, testQueryClient } from '../test/fixtures';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { copy, localDay, type JobSummary } from '@jh/shared';
import { server } from '../test/setup';
import App from './app';
import { COMPACT } from '@/lib/use-compact';
import { toast } from '@/lib/messages';

const job = (id: number, o: Partial<JobSummary> = {}): JobSummary => ({
  id, url: `https://x.test/${id}`, status: 'ingested', outcome: null, company: `Co${id}`, companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: null, salary: null, salaryShort: null, techs: ['Go'], score: 7, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01', roundCount: 0, why: null, archived: false, isNew: false, movedBack: false, snoozedFrom: null, snoozeUntil: null, wokeAt: null, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null, similarApplied: null, matchFailed: false, matchedBy: null, applyAgain: false, copyBlock: false, blockedBy: null, followUpOn: null, followUpReason: null, hasChat: false, stopped: !!o.duplicateOf && !o.applyAgain && o.status === 'initialized', ...o,
});
const serve = (body: object) => server.use(http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, ...body })));
const entry = (jobId: number, refresh = false) => ({ jobId, eventId: 100 + jobId, score: 3, below: 5, refresh, at: '2026-11-20T10:00:00.000Z' });
const integrations = () => server.use(http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: null, profile: null, task: null, view: 'none' } })));
const profileButton = () => screen.getByRole('button', { name: /^Profile menu/ });
/** The phone layout, switchable: `set(false)` is a window widened past the limit, told to every listener. */
const layout = () => {
  const real = window.matchMedia;
  const heard = new Set<() => void>();
  let compact = true;
  window.matchMedia = ((q: string) => ({ ...real(q), media: q, get matches() { return q === COMPACT && compact; }, addEventListener: (_: string, f: () => void) => { if (q === COMPACT) heard.add(f); }, removeEventListener: (_: string, f: () => void) => heard.delete(f) })) as never;
  return { set: (v: boolean) => act(() => { compact = v; heard.forEach((f) => f()); }), restore: () => { window.matchMedia = real; } };
};
const findBox = () => screen.findByRole('searchbox', { name: 'Find a job' });
/** What a search shows in place of the page; the page itself stays mounted, hidden. */
const results = () => within(document.querySelector<HTMLElement>('[data-search-results]')!);
const found = () => results().queryAllByRole('article');
/** Opens the avatar menu and picks a page from it. */
const goTo = async (page: 'Profile & settings' | 'Accounts') => { await openProfileMenu(); fireEvent.click(screen.getByRole('menuitem', { name: page })); };
let qc: ReturnType<typeof testQueryClient>;
const renderApp = () => {
  qc = testQueryClient();
  return render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
};

// The open job beside the Inbox's list: a pane, not a dialog.
const pane = () => screen.findByRole('region', { name: 'Open job' });
describe('App shell', () => {
  // The first job shows beside the list on every Inbox: answer for it (a test's own answer, added later, wins).
  beforeEach(() => server.use(http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id))))));
  beforeEach(() => server.use(
    http.get('*/api/skills', () => HttpResponse.json(skillsData())),
    http.get('*/api/profile', () => HttpResponse.json({ preferences: {}, resumeFile: null, resumeImportedAt: null, version: 1, staleCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, apply: {}, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10, toolCalls: 8 })),
    http.get('*/api/learning', () => HttpResponse.json(noLearning)),
    http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })),
    http.get('*/api/apply/answers', () => HttpResponse.json([])),
    http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
    http.get('*/api/activity', () => HttpResponse.json({ events: [] })),
  ));
  it('Filtered lists the folded links the list sends', async () => {
    serve({ jobs: [job(1)], folded: [{ jobId: 2, eventId: 20, at: '2026-12-01T00:00:00.000Z', by: 'app', waiting: true, mine: true, title: 'Cook', company: 'Folded Co', url: 'https://x.test/2', into: { history: [], status: 'ingested' } }] });
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Filtered' }));
    expect(await screen.findByRole('button', { name: /^Links added to a job you have/ })).toBeTruthy();
  });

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
  it('the Activity tab follows Searches, keeps the search box, and keeps its filters across tabs; it renders with no jobs', async () => {
    serve({ jobs: [] });
    server.use(http.get('*/api/activity', () => HttpResponse.json({ events: [{ at: `${localDay()}T10:00:00`, kind: 'added', who: 'you', jobId: 1, failed: false, applied: false, text: 'Added', detail: null }] })));
    renderApp();
    const names = (await screen.findAllByRole('tab')).map((t) => t.textContent);
    expect(names.indexOf('Activity')).toBe(names.findIndex((n) => n?.startsWith('Searches')) + 1);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Activity' }));
    expect(await screen.findByRole('heading', { name: 'Activity' })).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Find a job' })).toBeTruthy();
    const grouping = () => document.querySelector('button[title="Grouping"]')!;
    expect(grouping().textContent).toBe('Grouped by day');
    fireEvent.keyDown(grouping(), { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Grouped by job' }));
    expect(grouping().textContent).toBe('Grouped by job');
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^Inbox/ }));
    expect(screen.queryByRole('heading', { name: 'Activity' })).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Activity' }));
    await screen.findByRole('heading', { name: 'Activity' });
    expect(grouping().textContent).toBe('Grouped by job');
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
  describe('the Resumes tab', () => {
    const career = (on: boolean) => http.get('*/api/career', () => HttpResponse.json({ on, state: 'none', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 }));
    beforeEach(() => server.use(
      http.get('*/api/resumes/general', () => HttpResponse.json({ state: 'not-read', reason: 'My career has not read your resume yet.', action: 'career', check: null, hash: null, approvedAt: null, changed: false, uploadedName: null, generalName: 'AD-Resume.pdf', career: 'none' })),
      http.get('*/api/resumes/general/wording', () => HttpResponse.json({ state: 'none', draft: null, error: null, doc: null, removed: 0, hash: null, needsMatches: false })),
    ));
    const names = (all: HTMLElement[]) => all.map((b) => b.textContent!.replace(/\d.*$/, '').trim());

    it('shows only while Optimized resumes is on, between Applying and Board, desktop and phone', async () => {
      for (const on of [false, true]) {
        for (const phone of [false, true]) {
          const l = phone ? layout() : null;
          server.use(career(on), http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, jobs: [job(1)] })));
          renderApp();
          const items = () => (phone ? within(screen.getByRole('navigation', { name: 'Main' })).getAllByRole('button') : screen.getAllByRole('tab'));
          try {
            await waitFor(() => expect(qc.getQueryData(['career'])).toBeTruthy());
            await waitFor(() => expect(names(items())).toEqual(['Inbox', 'Applying', ...(on ? ['Resumes'] : []), 'Board', 'Searches', 'Activity']));
          } finally { l?.restore(); } // left in place, the phone layout would fail the tests after this one
          cleanup();
          localStorage.removeItem('jh.tabs');
        }
      }
    });

    it('is drawn at once, before the switch has answered, when it showed last time', async () => {
      localStorage.setItem('jh.tabs', JSON.stringify({ resumes: true }));
      server.use(http.get('*/api/career', () => new Promise<never>(() => undefined)));
      serve({ jobs: [job(1)] });
      renderApp();
      expect(await screen.findByRole('tab', { name: 'Resumes' })).toBeTruthy();
    });

    it('opens its page and writes it to the address', async () => {
      server.use(career(true));
      serve({ jobs: [job(1)] });
      renderApp();
      fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Resumes' }));
      expect(await screen.findByRole('tabpanel', { name: 'Resumes' })).toBeTruthy();
      expect(window.location.search).toBe('?tab=resumes');
    });

    it('the contact fix opens Application answers', async () => {
      server.use(career(true), http.get('*/api/resumes/general', () => HttpResponse.json({ state: 'check-failed', reason: 'x', action: 'profile', check: null, hash: null, approvedAt: null, changed: false, uploadedName: null, generalName: 'AD-Resume.pdf', career: 'done' })));
      serve({ jobs: [job(1)] });
      renderApp();
      fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Resumes' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Open Application answers' }));
      expect(await screen.findByRole('heading', { level: 2, name: 'Application answers' })).toBeTruthy();
    });

    it('a link to Resumes with the switch off lands on the Inbox, replacing the address', async () => {
      window.history.replaceState(null, '', '/?tab=resumes');
      const before = window.history.length;
      server.use(career(false));
      serve({ jobs: [job(1)] });
      renderApp();
      await waitFor(() => expect(window.location.search).toBe(''));
      expect(window.history.length).toBe(before);
      expect(screen.getByRole('tab', { name: 'Inbox 1' }).getAttribute('aria-selected')).toBe('true');
    });

    it('its Go to Inbox and Read my resume lead there', async () => {
      server.use(career(true));
      serve({ jobs: [job(1)] });
      renderApp();
      const openTab = async () => fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Resumes' }));
      await openTab();
      fireEvent.click(await screen.findByRole('button', { name: 'Go to Inbox' }));
      expect(window.location.search).toBe('');
      await openTab();
      fireEvent.click(await screen.findByRole('button', { name: 'Read my resume' }));
      expect(window.location.search).toBe('?tab=settings&section=career');
    });

    it('phone layout: the resume page takes the title bar and keeps the page switch', async () => {
      const l = layout();
      try {
        server.use(career(true));
        serve({ jobs: [job(1)] });
        renderApp();
        const nav = within(await screen.findByRole('navigation', { name: 'Main' }));
        fireEvent.click(await nav.findByRole('button', { name: 'Resumes' }));
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Resumes');
        fireEvent.click(await screen.findByRole('button', { name: /^General resume/ }));
        const titleBar = () => screen.getByRole('heading', { level: 1 }).closest('.hidden'); // jsdom lays nothing out: the class is what hides it
        await waitFor(() => expect(titleBar()).toBeTruthy());
        expect(screen.getAllByRole('navigation', { name: 'Main' })).toHaveLength(1);
        expect(screen.getAllByRole('main')).toHaveLength(1);
        fireEvent.click(within(screen.getByRole('region', { name: 'General resume' })).getByRole('button', { name: 'Resumes' }));
        await waitFor(() => expect(titleBar()).toBeNull());
        // The current page's own button, pressed on the resume page, goes back to the list.
        fireEvent.click(screen.getByRole('button', { name: /^General resume/ }));
        await waitFor(() => expect(titleBar()).toBeTruthy());
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: 'Resumes' }));
        expect(await screen.findByRole('button', { name: /^General resume/ })).toBeTruthy();
        expect(titleBar()).toBeNull();
      } finally { l.restore(); }
    });

    it('the wording review takes the app bars at both sizes, inside the one main', async () => {
      for (const phone of [false, true]) {
        const l = phone ? layout() : null;
        try {
          window.history.replaceState(null, '', '/?tab=resumes');
          window.history.pushState({ jhWording: true }, '');
          server.use(career(true), http.get('*/api/resumes/general/wording', () => HttpResponse.json({ state: 'none', draft: null, doc: null, removed: 0, hash: null })));
          serve({ jobs: [job(1)], aiPaused: { kind: 'ai_auth', message: 'Sign in again.' } });
          renderApp();
          await screen.findByRole('heading', { level: 2, name: 'Wording for your resume' });
          await waitFor(() => expect(document.querySelector('header')!.closest('.hidden')).toBeTruthy()); // jsdom lays nothing out: the class is what hides it
          if (phone) expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
          expect(screen.getAllByRole('main')).toHaveLength(1);
          // The app's notices go with the bars, as on a phone's Settings page.
          await waitFor(() => expect(document.querySelector('main')!.previousElementSibling!.textContent).toBeTruthy());
          expect(document.querySelector('main')!.previousElementSibling!.className).toBe('hidden');
        } finally { l?.restore(); }
        cleanup();
      }
    });

    it('phone: Back closes the line sheet first and the review stays as it was', async () => {
      const l = layout();
      try {
        const change = { id: 'a', lineId: 'l1', job: null, kind: 'reworded', terms: [], plus: [], old: 'Ran Postgres.', ai: 'Ran PostgreSQL.', text: 'Ran PostgreSQL.', reason: 'x', checked: null, status: 'new' };
        window.history.replaceState(null, '', '/?tab=resumes');
        window.history.pushState({ jhWording: true, n: 1 }, '');
        server.use(career(true), http.get('*/api/resumes/general/wording', () => HttpResponse.json({
          state: 'ready', removed: 0, hash: 'h', updatedAt: 1, contact: null, ids: { a: 'l1' }, draft: { terms: [], changes: [change], missing: [], jobs: 1 },
          doc: { v: 1, sections: [{ title: 'WORK', blocks: [{ kind: 'bullet', text: change.text, runs: [], ids: ['l1'] }] }] },
        })));
        serve({ jobs: [job(1)] });
        renderApp();
        fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
        fireEvent.click(await screen.findByRole('button', { name: /^Ran/ }));
        expect(await screen.findByRole('dialog', { name: 'About this line' })).toBeTruthy();
        const popped = vi.fn();
        window.addEventListener('popstate', popped);
        act(() => window.history.back());
        // The pop, then the app's step forward again.
        await waitFor(() => expect(popped).toHaveBeenCalledTimes(2));
        window.removeEventListener('popstate', popped);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        // Still on Resume: the window was not drawn anew.
        expect(screen.getByRole('article', { name: 'Draft resume' })).toBeTruthy();
      } finally { l.restore(); }
    });

    it('a link to Resumes with the switch on stays', async () => {
      window.history.replaceState(null, '', '/?tab=resumes');
      server.use(career(true));
      serve({ jobs: [job(1)] });
      renderApp();
      expect((await screen.findByRole('tab', { name: 'Resumes' })).getAttribute('aria-selected')).toBe('true');
      expect(window.location.search).toBe('?tab=resumes');
    });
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
    expect(icon.getAttribute('width')).toBe('28');
    expect(icon.getAttribute('height')).toBe('28');
    expect(icon.nextElementSibling).toBe(within(banner).getByRole('heading', { name: 'Job hunt' }));
  });

  it('a job with an open apply run leaves the Inbox count; Applying counts the run and the queue, with what needs you', async () => {
    const r = (id: number, state: string) => ({ id, jobId: id, company: `Co${id}`, title: 'Engineer', score: 7, state, reason: null, turn: null, pos: null, filled: false, line: '', startedAt: null, endedAt: null, jobBack: false });
    serve({ jobs: [job(1, { applying: { runId: 1, state: 'waiting' } }), job(2, { applying: { runId: 2, state: 'queued' } }), job(3, { applying: { runId: 3, state: 'confirm' }, isNew: true }), job(4), job(5, { isNew: true }), job(6, { applying: { runId: 6, state: 'stopped' }, isNew: true })] });
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: r(1, 'waiting'), queue: [r(2, 'queued')], finished: [r(3, 'confirm')], paused: false, enabled: true, needsYou: 2 })));
    renderApp();
    expect(await screen.findByRole('tab', { name: 'Applying 2, 2 needs you' })).toBeTruthy();
    // A stopped run's job is back in the Inbox (Stop puts the job back).
    expect(screen.getByRole('tab', { name: 'Inbox 3 2 new' })).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^Applying/ }), { button: 0 });
    expect(await screen.findByRole('heading', { name: 'Needs you' })).toBeTruthy();
    // The search covers every page, the Applying tab too.
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a job' }), { target: { value: 'zzz' } });
    expect(screen.getByText(/No jobs match "zzz"/)).toBeTruthy();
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
    fireEvent.click(await screen.findByRole('button', { name: /Co\d\s*Engineer/ }));
    const side = await screen.findByRole('complementary', { name: 'Apply for me' });
    fireEvent.click(await within(side).findByRole('button', { name: link }));
    expect((await screen.findByRole('button', { name: /^Application answers/ })).getAttribute('aria-current')).toBe('page');
    expect(await screen.findByRole('heading', { name: 'Apply for me' })).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^Inbox/ }), { button: 0 });
    await goTo('Profile & settings');
    expect((await screen.findByRole('button', { name: /^Resume and preferences/ })).getAttribute('aria-current')).toBe('page');
  });


  it('Show opens the run beside the list; Expand fills the screen, Show the list brings it back, Close removes it', async () => {
    const r = { id: 1, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, state: 'running', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: null, endedAt: null, jobBack: true };
    serve({ jobs: [job(1, { applying: { runId: 1, state: 'running' } })] });
    server.use(
      http.get('*/api/apply', () => HttpResponse.json({ now: r, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })),
      http.get('*/api/apply/runs/1', () => HttpResponse.json({ ...r, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1 })),
      http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
    );
    renderApp();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: /^Applying/ }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: /Co\d\s*Engineer/ }));
    expect(await screen.findByRole('complementary', { name: 'Apply for me' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Now' })).toBeTruthy(); // the list beside it
    const bar = () => screen.getByRole('banner').parentElement!;
    fireEvent.click(await screen.findByRole('button', { name: 'Expand' }));
    expect(await screen.findByRole('region', { name: 'Run screen' })).toBeTruthy();
    expect(bar().className).toBe('hidden');
    expect(screen.queryByRole('heading', { name: 'Now' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show the list' }));
    expect(await screen.findByRole('complementary', { name: 'Apply for me' })).toBeTruthy();
    expect(bar().className).not.toBe('hidden');
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Apply for me' })).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Apply for me' })).toBeNull());
    // Both panes stay: the list keeps its width, and the right one says what goes there.
    expect(screen.getByText('Select a run to see what the agent did')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Now' }).closest<HTMLElement>('[role="tabpanel"] > div')!.style.width).toBe('360px');
  });

  it('on a phone, Applying with no run open is the list alone, across the screen', async () => {
    const l = layout();
    try {
      const r = { id: 1, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, state: 'running', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: null, endedAt: null, jobBack: true };
      serve({ jobs: [job(1, { applying: { runId: 1, state: 'running' } })] });
      server.use(http.get('*/api/apply', () => HttpResponse.json({ now: r, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })));
      renderApp();
      fireEvent.click(await within(await screen.findByRole('navigation', { name: 'Main' })).findByRole('button', { name: /^Applying/ }));
      const list = (await screen.findByRole('heading', { name: 'Now' })).closest('[role="tabpanel"] > div')!;
      expect(list.className).toContain('flex-1');
      expect(screen.queryByText('Select a run to see what the agent did')).toBeNull();
      expect(screen.queryByRole('separator', { name: 'Resize the run list' })).toBeNull();
      expect((list as HTMLElement).style.width).toBe('');
    } finally { l.restore(); }
  });

  it('the run list has a divider, with a run open or not, and its width is remembered apart from the Inbox\'s', async () => {
    const r = { id: 1, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, state: 'running', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: null, endedAt: null, jobBack: true };
    serve({ jobs: [job(1, { applying: { runId: 1, state: 'running' } })] });
    server.use(
      http.get('*/api/apply', () => HttpResponse.json({ now: r, queue: [], finished: [], paused: false, enabled: true, needsYou: 0 })),
      http.get('*/api/apply/runs/1', () => HttpResponse.json({ ...r, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1 })),
      http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
    );
    const width = (name: string) => Number(screen.getByRole('separator', { name }).getAttribute('aria-valuenow'));
    const list = () => screen.getByRole('heading', { name: 'Now' }).closest<HTMLElement>('[role="tabpanel"] > div')!.style.width;
    const toApplying = async () => fireEvent.mouseDown(await screen.findByRole('tab', { name: /^Applying/ }), { button: 0 });
    const first = renderApp();
    await screen.findByRole('separator', { name: 'Resize the list' });
    const inbox = width('Resize the list');
    await toApplying();
    fireEvent.click(await screen.findByRole('button', { name: /Co\d\s*Engineer/ }));
    const side = await screen.findByRole('complementary', { name: 'Apply for me' });
    expect(width('Resize the run list')).toBe(360);
    fireEvent.keyDown(screen.getByRole('separator', { name: 'Resize the run list' }), { key: 'ArrowRight' });
    expect(width('Resize the run list')).toBe(376);
    expect(list()).toBe('376px');
    fireEvent.click(within(side).getByRole('button', { name: 'Close' }));
    await screen.findByText('Select a run to see what the agent did');
    expect(width('Resize the run list')).toBe(376);
    first.unmount();
    window.history.replaceState(null, '', '/');
    renderApp();
    await screen.findByRole('separator', { name: 'Resize the list' });
    expect(width('Resize the list')).toBe(inbox);
    await toApplying();
    await screen.findByRole('heading', { name: 'Now' });
    expect(list()).toBe('376px');
  });


  it.each([
    ['Change when it stops', { state: 'review', review: { page: 1, final: true, reason: 'always', unread: [], answered: 0, guessed: 0, fields: [], sentBefore: [] } }],
    ['Settings, Apply for me', { state: 'closed', reason: 'timed-out' }],
  ])("an expanded run's %s leaves the run screen for Settings", async (link, o) => {
    const r = { id: 1, jobId: 1, company: 'Co1', title: 'Engineer', score: 7, reason: null, turn: null, pos: null, filled: true, line: '', startedAt: null, endedAt: '2026-11-28T10:00:00.000Z', jobBack: true, ...o };
    serve({ jobs: [job(1, { applying: { runId: 1, state: 'review' } })] });
    server.use(
      http.get('*/api/apply', () => HttpResponse.json({ now: r, queue: [], finished: [], paused: false, enabled: true, needsYou: 1 })),
      http.get('*/api/apply/runs/1', () => HttpResponse.json({ ...r, control: 'agent', steps: [], questions: [], drafts: [], closeAt: null, keepOpenMin: 10, record: null, host: 'x.test', stepOf: null, page: 1, review: null, ...o })),
      http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
    );
    renderApp();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: /^Applying/ }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: /Co\d\s*Engineer/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Expand' }));
    const screenRegion = await screen.findByRole('region', { name: 'Run screen' });
    fireEvent.click(await within(screenRegion).findByRole('button', { name: link }));
    expect(screen.queryByRole('region', { name: 'Run screen' })).toBeNull();
    expect(await screen.findByRole('heading', { name: 'Apply for me' })).toBeTruthy();
  });


  it('a Board card\'s 💬 opens that job\'s chat beside it', async () => {
    serve({ jobs: [job(1, { company: 'Acme', status: 'applied' })] });
    server.use(
      http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false })),
      http.get('*/api/jobs/:id', () => HttpResponse.json(detail(1, { status: 'ingested', company: 'Acme' }))),
    );
    renderApp();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Board' }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Ask about Acme' }));
    expect(await screen.findByRole('heading', { name: /^Ask about Acme/ })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Open job' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(document.activeElement);
  });


  it('Add a source… opens AI tools with the add form', async () => {
    serve({ jobs: [job(1)] });
    server.use(
      http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false, sources: [] })),
      http.get('*/api/jobs/:id', () => HttpResponse.json(detail(1, { company: 'Co1' }))),
      http.get('*/api/ai-tools', () => HttpResponse.json({ servers: [], customAllowed: true })),
    );
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Ask about Co1' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Uses the post/ }));
    fireEvent.click(screen.getByRole('button', { name: /Add a source…/ }));
    expect(await screen.findByRole('heading', { name: 'Add a tool: which kind?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Chat and AI tools/ }).getAttribute('aria-current')).toBe('page');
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
    fireEvent.click(await screen.findByRole('button', { name: 'Ask about Co1' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Uses the post/ }));
    fireEvent.click(screen.getByRole('button', { name: /Add a source…/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^App(?!lication)/ }));
    fireEvent.click(screen.getByRole('button', { name: /^App(?!lication)/ }));
    release();
    fireEvent.click(screen.getByRole('button', { name: /^Chat and AI tools/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Chat and AI tools/ }));
    expect(await screen.findByRole('button', { name: 'Add a tool' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Add a tool: which kind?' })).toBeNull();
  });

  it('Open run goes to the run on Applying, and Ask chat puts the chat about its job beside it', async () => {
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
    fireEvent.click(await screen.findByRole('article'));
    fireEvent.click(await screen.findByRole('button', { name: 'Open run' }));
    const run = await screen.findByRole('complementary', { name: 'Apply for me' });
    expect((await screen.findByRole('tab', { name: /^Applying/ })).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(await within(run).findByRole('button', { name: 'Ask chat' }));
    expect(await screen.findByRole('heading', { name: /^Ask about Co1/ })).toBeTruthy();
    expect(screen.getByRole('complementary', { name: 'Apply for me' })).toBeTruthy(); // the run stays beside the chat
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Apply for me' })).getByRole('button', { name: 'Ask chat' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: /^Ask about Co1/ })).toBeNull()); // pressed again
  });

  it('the Inbox tab counts new live Inbox jobs, ignoring the search, archived and Done jobs', async () => {
    serve({
      jobs: [job(1, { isNew: true }), job(2, { isNew: true, status: 'initialized', progress: { step: 1, label: 'Reading' } }), job(3, { isNew: true }), job(4),
        job(5, { isNew: true, archived: true }), job(6, { isNew: true, status: 'done' })],
    });
    renderApp();
    expect(await screen.findByRole('tab', { name: 'Inbox 4 3 new' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Find a job'), { target: { value: 'Co4' } });
    expect(screen.getByRole('tab', { name: 'Inbox 4 3 new' })).toBeTruthy();
  });

  it('while the jobs are still out the Inbox shows the placeholder bubble', async () => {
    server.use(http.get('*/api/jobs', () => new Promise<never>(() => undefined)));
    renderApp();
    const inbox = await screen.findByRole('tab', { name: 'Inbox' });
    expect(inbox.querySelector('[data-slot="count-bubble"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(inbox.querySelector('[data-slot="count-bubble"]')?.className).toContain('border-border'); // bg-muted alone is invisible in dark
  });

  it('a failed jobs load leaves no Inbox bubble and no dot, not even the placeholder', async () => {
    localStorage.setItem('jh.tabs', JSON.stringify({ inbox: 4, fresh: 2 }));
    server.use(http.get('*/api/jobs', () => new HttpResponse(null, { status: 500 })));
    renderApp();
    await screen.findByRole('button', { name: 'Try again' }, { timeout: 5000 });
    const inbox = screen.getByRole('tab', { name: 'Inbox' });
    expect(inbox.querySelector('[data-slot="count-bubble"]')).toBeNull();
    expect(within(inbox).queryByTitle(/new/)).toBeNull();
  });

  it('with no new jobs the Inbox tab shows only its count', async () => {
    serve({ jobs: [job(1), job(2)] });
    renderApp();
    expect(await screen.findByRole('tab', { name: 'Inbox 2' })).toBeTruthy();
  });

  it('Mark new as seen is in the Inbox tab only', async () => {
    serve({ jobs: [job(1, { isNew: true }), job(2, { isNew: true }), job(3, { isNew: true })] });
    renderApp();
    const panel = () => within(document.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]')!);
    await screen.findByRole('button', { name: 'Mark 3 new as seen' });
    expect(panel().getByRole('button', { name: 'Mark 3 new as seen' })).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Board' }), { button: 0 });
    await waitFor(() => expect(panel().queryByRole('button', { name: 'Mark 3 new as seen' })).toBeNull());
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

  it('with no jobs and no profile the page asks for the resume, without the banner; an upload leads on to the empty list', async () => {
    let noProfile = true;
    let sent = 0;
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], noProfile, rejected: [], line: 5 })),
      http.post('*/api/profile/resume', () => { sent++; noProfile = false; return HttpResponse.json({}); }),
    );
    renderApp();
    expect(await screen.findByRole('heading', { name: 'Start with your resume' })).toBeTruthy();
    expect(screen.queryByText(copy.fitNeedsProfile)).toBeNull();
    expect(screen.queryByText('No jobs yet')).toBeNull();
    fireEvent.change(screen.getByLabelText('Resume file'), { target: { files: [new File(['x'], 'cv.pdf')] } });
    expect(await screen.findByRole('heading', { name: 'No jobs yet' })).toBeTruthy();
    expect(sent).toBe(1);
  });

  it('No jobs yet: Set up a search opens Searches on a new search', async () => {
    serve({ jobs: [] });
    server.use(http.get('*/api/searches', () => HttpResponse.json({ searches: [] })));
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Set up a search' }));
    expect(await screen.findByLabelText('What to search for, one on each line')).toBeTruthy();
    expect(window.location.search).toBe('?tab=searches');
  });

  it('the server screen names no data path', async () => {
    server.use(http.get('*/api/jobs', () => new HttpResponse(null, { status: 500 })));
    renderApp();
    await screen.findByText("Can't reach the job hunt server");
    expect(screen.queryByText(/\.job-hunt|sqlite/)).toBeNull();
  });

  it('a job still being read is named by its link, and the search matches the link', async () => {
    serve({ jobs: [job(1, { company: null, title: null, score: null, status: 'initialized', progress: { step: 1, label: 'Reading' }, url: 'https://www.jobs.example.com/careers/rust-dev/?utm=1' }), job(2, { company: 'Other' })] });
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Reading 1 new job' }));
    expect(screen.getByText('jobs.example.com/careers/rust-dev')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Find a job'), { target: { value: 'RUST-dev' } });
    expect(found()).toHaveLength(1);
    expect(results().queryByText('Other')).toBeNull();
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

  it('a search with no match says so and what it looks at; Clear search gives the page back and focuses the box', async () => {
    serve({ jobs: [job(1), job(2, { techs: ['Rust'], company: 'Acme' })] });
    renderApp();
    const box = await findBox();
    expect(box.getAttribute('placeholder')).toBe('Find a job');
    fireEvent.change(box, { target: { value: 'kotlin' } });
    expect(screen.getByRole('heading', { name: 'No jobs match "kotlin"' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'No jobs match "kotlin"' }).matches('[data-focus-home][tabindex="-1"]')).toBe(true);
    expect(screen.getByText('The search looks at company, title, technology, place, pay and link, in all your jobs.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'To decide' })).toBeNull(); // the page is hidden from the tree
    fireEvent.click(results().getByRole('button', { name: 'Clear search' }));
    expect((box as HTMLInputElement).value).toBe('');
    expect(screen.queryByText(/No jobs match/)).toBeNull();
    expect(screen.getByRole('heading', { name: 'To decide' })).toBeTruthy();
    expect(document.activeElement).toBe(box);
  });

  it('Escape in the box clears it and returns to the page that was open; so does its Clear search button', async () => {
    serve({ jobs: [job(1)] });
    renderApp();
    const box = await findBox();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Board' }), { button: 0 });
    for (const clear of [() => fireEvent.keyDown(box, { key: 'Escape' }), () => fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))]) {
      fireEvent.change(box, { target: { value: 'co1' } });
      expect(found()).toHaveLength(1);
      clear();
      expect((box as HTMLInputElement).value).toBe('');
      expect(document.querySelector('[data-search-results]')).toBeNull();
      expect(screen.getByRole('tab', { name: 'Board' }).getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(box);
    }
  });

  it.each(['Board', 'Inbox 1'])('pressing the %s tab while searching closes the search', async (name) => {
    serve({ jobs: [job(1)] });
    renderApp();
    const box = await findBox();
    fireEvent.change(box, { target: { value: 'co1' } });
    const tab = screen.getByRole('tab', { name });
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.click(tab);
    expect((box as HTMLInputElement).value).toBe('');
    expect(document.querySelector('[data-search-results]')).toBeNull();
  });

  it('the search finds a job in each place, listed once and in order, from any page; a row opens its job', async () => {
    const jobs = [
      job(1, { followUpOn: localDay() }), job(2, { status: 'applied', followUpOn: localDay() }), job(3, { applying: { runId: 3, state: 'queued' } }), job(4, { status: 'applied' }),
      job(5, { status: 'screening' }), job(6, { status: 'interviewing' }), job(7, { status: 'offered' }), job(8, { status: 'negotiation' }), job(9, { status: 'snoozed' }),
      job(10, { status: 'done' }), job(11, { status: 'initialized', error: { run: 'read', kind: 'unknown', message: 'x' } }), job(12, { status: 'done' }),
      job(13, { status: 'done' }), job(14, { status: 'initialized', duplicateOf: { id: 1 } as never }), job(15, { archived: true }),
    ];
    serve({ jobs, rejected: [entry(10)], duplicates: [{ jobId: 12, eventId: 112, dupOf: 1, confidence: 90, at: '2026-11-20T10:00:00.000Z', looks: 1 }] });
    server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(detail(5, { company: 'Co5' }))), http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])));
    renderApp();
    const box = await findBox();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Activity' }), { button: 0 });
    fireEvent.change(box, { target: { value: ' ENGINEER ' } });
    expect(results().getByRole('heading', { level: 2 }).textContent).toBe('14 matches in all your jobs');
    expect(results().getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'To decide 2', 'Follow up 1', 'Applying 1', 'Applied 1', 'Screening 1', 'Interviewing 1', 'Offered 1', 'Negotiation 1', 'Snoozed 1', 'Filtered 2', 'Could not be read 1', 'Finished 1',
    ]);
    const ids = found().map((a) => Number(a.getAttribute('data-job-id')));
    expect([...ids].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    const row = results().getByRole('button', { name: /Co5/ });
    expect(row.textContent).toBe('7.0Co5EngineerRemote');
    fireEvent.click(row);
    // Screening is on the Board: the job opens there, and the results make way.
    await waitFor(() => expect(window.location.search).toBe('?tab=board&stage=screening&job=5'));
    expect((box as HTMLInputElement).value).toBe('');
    act(() => window.history.back());
    await waitFor(() => expect((box as HTMLInputElement).value).toBe(' ENGINEER '));
    expect(found()).toHaveLength(14);
  });

  it('the Inbox count is To decide alone: a due follow-up adds nothing, nor does a failed read or a snoozed or later-stage job', async () => {
    serve({
      jobs: [job(1, { followUpOn: localDay() }), job(2, { status: 'initialized', progress: { step: 1, label: 'Reading' } }), job(3, { status: 'applied', followUpOn: localDay() }), job(4, { status: 'screening', followUpOn: '2026-01-01' }),
        job(5, { status: 'applied', followUpOn: '2999-01-01' }), job(6, { status: 'initialized', error: { run: 'read', kind: 'unknown', message: 'x' } }), job(7, { status: 'initialized', duplicateOf: { id: 1 } as never }), job(8, { status: 'snoozed', followUpOn: '2026-01-01' }), job(9, { status: 'initialized', error: { run: 'read', kind: 'unknown', message: 'x' }, followUpOn: localDay() })],
    });
    renderApp();
    // 1, 2 and the stopped copy 7. 3, 4 and the failed read 9 are due, so Follow up only.
    expect(await screen.findByRole('tab', { name: 'Inbox 3' })).toBeTruthy();
  });

  it.each([
    ['text the company, title and techs match', [job(1, { company: 'Acme', techs: ['Rust'] }), job(2, { company: 'Zed', title: 'Designer', techs: [] })], ['ACME', 'rUST']],
    ['the poster names a post came through', [job(1, { company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders', 'Dice'] }), job(2)], ['ladders', 'DICE']],
    ['the posted salary and the short one its card shows', [job(1, { salary: '$177,000.00 - $284,000.00', salaryShort: '$177K/yr - $284K/yr' }), job(2)], ['177,000', '177K']],
    ['location and work mode', [job(1, { location: 'Berlin', workMode: 'Hybrid' }), job(2, { location: 'Lisbon' })], ['berlin', 'HYBRID']],
    ['a poster shown as the company', [job(1, { company: 'Ladders', companySource: 'poster', via: ['Ladders', 'Dice'] }), job(2)], ['ladders', 'DICE']],
    ['a title', [job(2, { company: 'Zed', title: 'Designer' }), job(1)], ['design']],
  ])('the search finds %s', async (_, jobs, queries) => {
    serve({ jobs });
    renderApp();
    const box = await findBox();
    for (const q of queries) {
      fireEvent.change(box, { target: { value: q } });
      expect(found().map((a) => a.getAttribute('data-job-id')), q).toEqual([String(jobs[0].id)]);
    }
  });

  it('phone layout: the bottom bar says how many Inbox jobs are new', async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    try {
      serve({ jobs: [job(1, { isNew: true }), job(2)] });
      renderApp();
      expect(await screen.findByRole('button', { name: 'Inbox 2 1 new' })).toBeTruthy();
    } finally { window.matchMedia = real; }
  });

  it('Escape on a result closes the search and puts focus in the box', async () => {
    serve({ jobs: [job(1)] });
    renderApp();
    const box = await findBox();
    fireEvent.change(box, { target: { value: 'co1' } });
    const row = results().getByRole('button', { name: /Co1/ });
    row.focus();
    fireEvent.keyDown(row, { key: 'Escape' });
    expect(document.querySelector('[data-search-results]')).toBeNull();
    expect(document.activeElement).toBe(box);
  });

  it('a result says its pay and place, and is marked new', async () => {
    serve({ jobs: [job(1, { salaryShort: '$180K/yr', location: 'Berlin', isNew: true })] });
    renderApp();
    fireEvent.change(await findBox(), { target: { value: 'co1' } });
    expect(results().getByRole('button', { name: /Co1/ }).textContent).toBe('7.0Co1NewEngineer$180K/yr · Remote · Berlin');
  });

  describe('the two layouts', () => {
    let screen_: ReturnType<typeof layout>;
    beforeEach(() => { screen_ = layout(); });
    afterEach(() => screen_.restore());
    const nav = () => within(screen.getByRole('navigation', { name: 'Main' }));

    it('follow the window across the limit, and focus goes to the matching control', async () => {
      serve({ jobs: [job(1)] });
      renderApp();
      const board = await screen.findByRole('button', { name: 'Board' });
      fireEvent.click(board);
      board.focus();
      screen_.set(false);
      expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Board' })));
      screen_.set(true);
      await waitFor(() => expect(document.activeElement).toBe(nav().getByRole('button', { name: 'Board' })));
      for (const name of ['Add jobs', 'Find a job']) {
        screen.getByRole('button', { name }).focus();
        screen_.set(false);
        const twin = () => (name === 'Add jobs' ? screen.getByRole('button', { name }) : screen.getByRole('searchbox', { name }));
        await waitFor(() => expect(document.activeElement, name).toBe(twin()));
        screen_.set(true);
        await waitFor(() => expect(document.activeElement, name).toBe(screen.getByRole('button', { name })));
      }
    });

    it('widening never changes the page or drops the search: a tab takes focus only when it is the current page\'s', async () => {
      serve({ jobs: [job(1)] });
      renderApp();
      await screen.findByRole('navigation', { name: 'Main' });
      const current = () => within(screen.getByRole('tablist', { name: 'Main' })).getByRole('tab', { selected: true });
      // Activity, then browser Back to the Inbox: Activity's button still has focus.
      fireEvent.click(nav().getByRole('button', { name: 'Activity' }));
      nav().getByRole('button', { name: 'Activity' }).focus();
      await waitFor(() => expect(window.location.search).toBe('?tab=activity'));
      act(() => { window.history.replaceState(null, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); });
      screen_.set(false);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Inbox 1' })));
      expect(current().textContent).toBe('Inbox 1');
      screen_.set(true);
      fireEvent.click(screen.getByRole('button', { name: 'Find a job' }));
      fireEvent.change(screen.getByRole('searchbox', { name: 'Find a job' }), { target: { value: 'co1' } });
      nav().getByRole('button', { name: 'Board' }).focus();
      screen_.set(false);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Inbox 1' })));
      expect(current().textContent).toBe('Inbox 1');
      expect(found()).toHaveLength(1);
    });

    it('keep an open profile menu across the limit', async () => {
      serve({ jobs: [job(1)] });
      renderApp();
      await screen.findByRole('navigation', { name: 'Main' });
      fireEvent.keyDown(profileButton(), { key: 'Enter' });
      const menu = await screen.findByRole('menu');
      screen_.set(false);
      expect(screen.getByRole('menu')).toBe(menu);
    });

    it('Clear search and Escape in the results close the phone\'s box and focus its icon', async () => {
      serve({ jobs: [job(1)] });
      renderApp();
      const icon = () => screen.getByRole('button', { name: 'Find a job' });
      await screen.findByRole('navigation', { name: 'Main' });
      for (const [q, clear] of [['zzz', () => fireEvent.click(results().getByRole('button', { name: 'Clear search' }))], ['co1', () => fireEvent.keyDown(found()[0], { key: 'Escape' })]] as const) {
        fireEvent.click(icon());
        fireEvent.change(screen.getByRole('searchbox', { name: 'Find a job' }), { target: { value: q } });
        clear();
        expect(screen.queryByRole('searchbox'), q).toBeNull();
        expect(document.activeElement, q).toBe(icon());
      }
    });

    it('messages have their own row above the bottom bar', async () => {
      serve({ jobs: [job(1)] });
      renderApp();
      const nav = await screen.findByRole('navigation', { name: 'Main' });
      act(() => { toast('Saved'); });
      const bar = await waitFor(() => { const e = document.querySelector<HTMLElement>('[data-message-bar]'); expect(e).toBeTruthy(); return e!; });
      expect(bar.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      act(() => { toast.dismiss(); });
    });

    it('after Resume takes the banner away, focus goes to the page\'s bottom bar button', async () => {
      let paused = true;
      server.use(
        http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(1)], noProfile: false, rejected: [], line: 5, ...(paused && { aiPaused: { kind: 'ai_auth', message: 'x' } }) })),
        http.post('*/api/ai/resume', () => { paused = false; return new HttpResponse(null, { status: 201 }); }),
      );
      renderApp();
      fireEvent.click((await screen.findByRole('navigation', { name: 'Main' }).then((n) => within(n))).getByRole('button', { name: 'Board' }));
      const resume = screen.getByRole('button', { name: 'Resume' });
      resume.focus();
      fireEvent.click(resume);
      // The phone Board's resting place: the stage on show.
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Applied 0' })));
    });

    it('the bottom bar shows the To decide count and says the new jobs', async () => {
      serve({ jobs: Array.from({ length: 124 }, (_, i) => job(i + 1, { isNew: true })) });
      renderApp();
      const inbox = await screen.findByRole('button', { name: 'Inbox 124 124 new' });
      expect(within(inbox).getByTitle('124 new')).toBeTruthy();
    });
  });

  it('browser Back to another page closes the search', async () => {
    serve({ jobs: [job(1)] });
    renderApp();
    const box = await findBox();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Board' }), { button: 0 });
    await waitFor(() => expect(window.location.search).toBe('?tab=board'));
    fireEvent.change(box, { target: { value: 'co1' } });
    act(() => { window.history.replaceState(null, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(document.querySelector('[data-search-results]')).toBeNull();
    expect((box as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('tab', { name: 'Inbox 1' }).getAttribute('aria-selected')).toBe('true');
  });

  it('Back from a job opened in the results shows them again, its row in the job\'s new place', async () => {
    let status: JobSummary['status'] = 'ingested';
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(1, { status })], noProfile: false, rejected: [], line: 5 })),
      http.get('*/api/jobs/:id', () => HttpResponse.json(detail(1, { company: 'Co1' }))), http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
    );
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
    fireEvent.change(await findBox(), { target: { value: 'co1' } });
    fireEvent.click(results().getByRole('button', { name: /Co1/ }));
    await waitFor(() => expect(window.location.search).toBe('?job=1'));
    status = 'applied';
    await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
    act(() => window.history.back());
    await waitFor(() => expect(results().getByRole('heading', { name: 'Applied 1' })).toBeTruthy());
  });

  describe('focus when the chat closes', () => {
    beforeEach(() => server.use(
      http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false, sources: [] })),
      http.get('*/api/jobs/:id', () => HttpResponse.json(detail(1, { company: 'Co1' }))), http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
      http.get('*/api/profile', () => HttpResponse.json({})), http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: null, profile: null, task: null, view: 'none' } })),
    ));

    it('closing the chat gives focus back to the button that opened it', async () => {
      serve({ jobs: [job(1)] });
      renderApp();
      const opener = await within(await screen.findByRole('article')).findByRole('button', { name: 'Ask about Co1' });
      opener.focus();
      fireEvent.click(opener);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' })));
      fireEvent.click(screen.getByRole('button', { name: 'Hide chat' }));
      await waitFor(() => expect(document.activeElement).toBe(opener));
    });

    it('Escape in the chat closes it, and the focus goes back the same way', async () => {
      serve({ jobs: [job(1)] });
      renderApp();
      const opener = await within(await screen.findByRole('article')).findByRole('button', { name: 'Ask about Co1' });
      opener.focus();
      fireEvent.click(opener);
      const box = await screen.findByRole('textbox', { name: 'Message' });
      fireEvent.keyDown(box, { key: 'Escape' });
      await waitFor(() => expect(document.activeElement).toBe(opener));
      expect(screen.queryByRole('region', { name: 'Chat' })).toBeNull();
    });

    it('a chat opened by a link: closing it puts focus on the job', async () => {
      serve({ jobs: [job(1)] });
      window.history.replaceState(null, '', '/?chat=1');
      renderApp();
      const close = await screen.findByRole('button', { name: 'Hide chat' });
      close.focus();
      fireEvent.click(close);
      await waitFor(() => expect(document.activeElement?.hasAttribute('data-job-title')).toBe(true));
    });
  });

  it('a poster shown as the company reads "posted by" in the results', async () => {
    serve({ jobs: [job(1, { company: 'Ladders', companySource: 'poster', via: ['Ladders', 'Dice'] })] });
    renderApp();
    fireEvent.change(await findBox(), { target: { value: 'dice' } });
    expect(results().getByText('posted by Ladders → Dice')).toBeTruthy();
  });

  it('phone layout: a title bar and a bottom bar in place of the tabs; the search icon opens the box, Escape closes it', async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    try {
      serve({ jobs: [job(1)] });
      renderApp();
      const nav = within(await screen.findByRole('navigation', { name: 'Main' }));
      expect(await nav.findByRole('button', { name: 'Inbox 1' })).toBeTruthy();
      expect(screen.queryByRole('tab')).toBeNull();
      expect(nav.getAllByRole('button').map((b) => b.textContent)).toEqual(['Inbox 1', 'Applying', 'Board', 'Searches', 'Activity']);
      const current = () => nav.getAllByRole('button').filter((b) => b.getAttribute('aria-current') === 'page').map((b) => b.textContent);
      expect(current()).toEqual(['Inbox 1']);
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Inbox');
      expect(screen.getByRole('tabpanel', { name: 'Inbox' })).toBeTruthy();
      fireEvent.click(nav.getByRole('button', { name: 'Board' }));
      expect(current()).toEqual(['Board']);
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Board');
      expect(screen.queryByRole('searchbox')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Find a job' }));
      const box = screen.getByRole('searchbox', { name: 'Find a job' });
      expect(document.activeElement).toBe(box);
      fireEvent.change(box, { target: { value: 'co1' } });
      expect(found()).toHaveLength(1);
      fireEvent.keyDown(box, { key: 'Escape' });
      expect(screen.queryByRole('searchbox')).toBeNull();
      expect(document.querySelector('[data-search-results]')).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Find a job' }));
      expect(current()).toEqual(['Board']);
      // The bottom bar closes a search too, the box with it.
      fireEvent.click(screen.getByRole('button', { name: 'Find a job' }));
      fireEvent.click(nav.getByRole('button', { name: 'Board' }));
      expect(screen.queryByRole('searchbox')).toBeNull();
      // Settings has no button down here; the title says where you are.
      await goTo('Profile & settings');
      expect(current()).toEqual([]);
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Settings');
    } finally { window.matchMedia = real; }
  });

  it('Profile & settings opens the profile and marks it the current page (navigation, not a toggle); Inbox or Board returns', async () => {
    serve({ jobs: [job(1)] });
    renderApp();
    await screen.findByRole('tab', { name: 'Inbox 1' });
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Inbox 1', 'Applying ', 'Board', 'Searches', 'Activity']);
    expect(profileButton().getAttribute('aria-current')).toBeNull();
    await goTo('Profile & settings');
    expect(await screen.findByLabelText('Lowest base salary')).toBeTruthy();
    expect(profileButton().getAttribute('aria-current')).toBe('page');
    expect(profileButton().hasAttribute('aria-pressed')).toBe(false);
    await goTo('Profile & settings'); // choosing it again stays on the page it names
    expect(profileButton().getAttribute('aria-current')).toBe('page');
    expect(screen.getByLabelText('Lowest base salary')).toBeTruthy();
    for (const name of ['Board', 'Inbox 1']) {
      fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
      await waitFor(() => expect(screen.getByRole('tab', { name }).getAttribute('aria-selected')).toBe('true'));
      expect(profileButton().getAttribute('aria-current')).toBeNull();
      expect(screen.queryByLabelText('Lowest base salary')).toBeNull();
      await goTo('Profile & settings');
    }
  });

  it('banners render above the empty screen when there are no live jobs', async () => {
    serve({ jobs: [job(1, { archived: true })], aiPaused: { kind: 'ai_auth', message: 'x' }, noProfile: true });
    renderApp();
    expect(await screen.findByText('Start with your resume')).toBeTruthy();
    expect(screen.getByText(/Claude is logged out/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up profile' })).toBeNull();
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

  it('an open panel on a snoozed job follows the list when the job wakes: the stage button comes back, with no refresh', async () => {
    const snoozed = { status: 'snoozed' as const, snoozedFrom: 'applied' as const, snoozeUntil: '2026-12-17T10:30:00.000Z' };
    let now: Partial<JobSummary> = snoozed;
    let detailGets = 0;
    let location = 'Berlin';
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(1, { ...now, location })], noProfile: false, rejected: [], line: 5 })),
      http.get('*/api/jobs/1', () => { detailGets++; return HttpResponse.json(detail(1, now as never)); }),
    );
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Snoozed 1' }));
    fireEvent.click(await screen.findByRole('article'));
    const panel = await pane();
    expect(await within(panel).findByRole('button', { name: 'Move back to Applied' })).toBeTruthy();
    const before = detailGets;
    location = 'Paris'; // the list changes (so the check runs) but not the status, the score or the matching
    await act(async () => { await qc.refetchQueries({ queryKey: ['jobs'] }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(detailGets).toBe(before); // the same in all three: no refetch of the detail
    now = { status: 'applied', wokeAt: '2026-12-17T10:30:00.000Z' };
    await act(async () => { await qc.refetchQueries({ queryKey: ['jobs'] }); });
    expect(await within(panel).findByRole('button', { name: 'Stage: Applied. Change' })).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: 'Move back to Applied' })).toBeNull();
  });

  describe('with To decide cards under the open panel (they carry the same snooze marks)', () => {
    let st: 'ingested' | 'snoozed';
    beforeEach(() => localStorage.setItem('jh.afterMove', '"stay"')); // the job stays, with Change date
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
      const panel = await pane();
      await within(panel).findByRole('button', { name: 'Snooze for 1 day' });
      return panel;
    };

    it('snoozing from the panel and undoing it leaves focus on the panel\'s heading, not on a card or a button', async () => {
      const panel = await open();
      const snooze = within(panel).getByRole('button', { name: 'Snooze for 1 day' });
      snooze.focus(); // as a browser does on a press
      fireEvent.click(snooze);
      await within(panel).findByRole('button', { name: 'Change date' });
      const title = () => panel.querySelector('[data-job-title]');
      await waitFor(() => expect(document.activeElement).toBe(title()));
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await within(panel).findByRole('button', { name: 'Snooze for 1 day' });
      await waitFor(() => expect(document.activeElement).toBe(title()));
    });

    it('cancelling Specify from the panel\'s chevron returns focus to that chevron, not a card\'s', async () => {
      const panel = await open();
      const chevron = within(panel).getByRole('button', { name: 'Choose snooze time' });
      fireEvent.pointerDown(chevron, { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Pick a date and time…' }));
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
    const panel = await pane();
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

  it('clicking an Inbox row opens the job beside the list, with no dialog', async () => {
    serve({ jobs: [job(1)] });
    server.use(http.get('*/api/jobs/1', () => HttpResponse.json({ ...job(1), notes: '', parse: null, companyResearch: null, scoreDetail: null, yourScores: {}, rounds: [], timeline: [], noProfile: false })));
    renderApp();
    fireEvent.click(await screen.findByRole('article'));
    expect(await within(await pane()).findByRole('button', { name: 'I applied' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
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
      fireEvent.click(await screen.findByRole('button', { name: 'Lowered from 5.0 to 4.0 by what it learned from you' }));
      fireEvent.click(await screen.findByRole('button', { name: copy.learning.seeLearned }));
      const heading = await screen.findByRole('heading', { name: 'What it learned' });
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
      server.use(http.get('*/api/jobs/1', () => HttpResponse.json(detail(1, { status: 'done', outcome: 'Abandoned', score: 3 }))));
      renderApp();
      fireEvent.click(await screen.findByRole('button', { name: 'Filtered 1' }));
      fireEvent.click(await screen.findByRole('article'));
      fireEvent.click(await screen.findByRole('button', { name: 'See the rule' }));
      const li = await waitFor(() => { const el = document.getElementById('rule-7'); if (!el) throw new Error('no row'); return el; });
      await waitFor(() => expect(document.activeElement).toBe(li));
      expect(scroll.mock.calls[scroll.mock.contexts.indexOf(li)]).toEqual([{ block: 'center' }]);
      expect(li.hasAttribute('data-flash')).toBe(true);
    } finally { Element.prototype.scrollIntoView = orig; }
  });

  it.each([
    ['See the limit', {}, '#auto-dismiss h2', 'Scoring', 'Filter out jobs for me'],
    ['See the rule', { dealbreaker: 'no onsite' }, '#preferences h2', 'Resume and preferences', 'Never show me'],
  ])('%s (%o) lands on its own Settings page, the section marked', async (link, why, target, page, heading) => {
    serve({ jobs: [job(1, { status: 'done', outcome: 'Abandoned', score: 3 })], rejected: [{ ...entry(1), ...why }] });
    server.use(http.get('*/api/jobs/1', () => HttpResponse.json(detail(1, { status: 'done', outcome: 'Abandoned', score: 3 }))));
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Filtered 1' }));
    fireEvent.click(await screen.findByRole('article'));
    fireEvent.click((await screen.findAllByRole('button', { name: link }))[0]);
    const h = await waitFor(() => { const el = document.querySelector<HTMLElement>(target); if (!el) throw new Error('not there'); return el; });
    await waitFor(() => expect(document.activeElement).toBe(h));
    expect(h.textContent).toBe(heading);
    expect(h.closest('section')!.hasAttribute('data-flash')).toBe(true);
    expect(screen.getByRole('button', { name: new RegExp(`^${page}`) }).getAttribute('aria-current')).toBe('page');
  });

  it("a skill's box leads to the My skills page, its heading focused", async () => {
    serve({ jobs: [job(1)] });
    const item = { name: 'APIs', need: 'required', importance: 'normal', similarOk: false, quote: '', result: 'match', options: [{ skill: 'APIs', match: 'yes', by: 'APIs', year: 2026, evidence: '' }] };
    server.use(
      http.get('*/api/jobs/1', () => HttpResponse.json(detail(1, { scoreDetail: { score: 7, rationale: 'Fits.', strengths: [], gaps: [], dealbreakersHit: [] }, score: 7, scoreShare: 80, scoreLine: 7, skillScore: 10, skillCounts: { matched: 1, total: 1 } }))),
      http.get('*/api/jobs/1/skills', () => HttpResponse.json({ reason: null, error: null, attempts: 1, source: 'page', matchedAt: null, stale: false, result: { score: 10, limit: null, required: { matched: 1, total: 1 }, items: [item] }, aiSkills: 7, waiting: null, noTechnology: false })),
      http.get('*/api/skills', () => HttpResponse.json({ skills: [], settings: { window: 5, share: 80, mode: 'on', autoResume: true, autoLinkedin: true }, list: { state: 'done', error: null, current: true, madeAt: null, changed: [], sources: { resume: true, linkedin: false } }, matches: {}, lastError: null, paused: false })),
    );
    renderApp();
    fireEvent.click(await screen.findByRole('article'));
    fireEvent.mouseDown(await screen.findByRole('tab', { name: /^Skills/ }), { button: 0 });
    fireEvent.click((await screen.findAllByRole('button', { name: /APIs/ }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'My skills' }));
    const heading = await screen.findByRole('heading', { name: 'My skills' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByRole('button', { name: /^My skills/ }).getAttribute('aria-current')).toBe('page');
  });

  it('See what the scorer learned from a job opened on Settings > Integrations lands on What it learned and its heading', async () => {
    serve({ jobs: [job(1)] });
    const learning = { kind: 'below', rated: 3, deletedGone: null };
    server.use(
      http.get('*/api/jobs/1', () => HttpResponse.json({ ...job(1), notes: '', parse: null, companyResearch: null, scoreDetail: { score: 7, rationale: 'Fits.', strengths: [], gaps: [], dealbreakersHit: [] }, yourScores: {}, rounds: [], timeline: [], noProfile: false, learning })),
      http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: null, profile: null, task: null, view: 'none' } })),
      http.post('*/api/jobs', () => HttpResponse.json({ created: [], new: [], duplicates: [{ url: 'https://x.test/1', id: 1, status: 'ingested' }], archived: [], invalid: [], repeatedInBatch: [] })),
    );
    renderApp();
    await goTo('Profile & settings');
    fireEvent.click(await screen.findByRole('button', { name: /^Accounts/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Accounts/ }).getAttribute('aria-current')).toBe('page'));
    // Add jobs is the one way to open a job while Settings shows: Open on a link already on the board.
    fireEvent.click(screen.getByRole('button', { name: 'Add jobs' }));
    fireEvent.change(await screen.findByLabelText('Job links, one on each line'), { target: { value: 'https://x.test/1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    fireEvent.click(await screen.findByRole('button', { name: copy.learning.seeLearned }));
    const heading = await screen.findByRole('heading', { name: 'What it learned' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByRole('button', { name: /^What it learned/ }).getAttribute('aria-current')).toBe('page');
  });

  it('Settings opens on its Profile sub-tab each time you come back to it', async () => {
    serve({ jobs: [job(1)] });
    integrations();
    renderApp();
    await goTo('Profile & settings');
    fireEvent.click(await screen.findByRole('button', { name: /^Accounts/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Accounts/ }).getAttribute('aria-current')).toBe('page'));
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^Inbox/ }), { button: 0 });
    await goTo('Profile & settings');
    await waitFor(() => expect(screen.getByRole('button', { name: /^Resume and preferences/ }).getAttribute('aria-current')).toBe('page'));
  });

  describe('profile menu', () => {
    const current = (name: RegExp) => screen.getByRole('button', { name }).getAttribute('aria-current');

    it('Integrations in the menu opens Settings on its Integrations sub-tab', async () => {
      serve({ jobs: [job(1)] });
      integrations();
      renderApp();
      await goTo('Accounts');
      await waitFor(() => expect(current(/^Accounts/)).toBe('page'));
      expect(profileButton().getAttribute('aria-current')).toBe('page');
    });

    it('Profile & settings in the menu brings Settings back to its Profile sub-tab from Integrations', async () => {
      serve({ jobs: [job(1)] });
      integrations();
      renderApp();
      await goTo('Accounts');
      await waitFor(() => expect(current(/^Accounts/)).toBe('page'));
      await goTo('Profile & settings');
      await waitFor(() => expect(current(/^Resume and preferences/)).toBe('page'));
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
    await goTo('Profile & settings');
    expect(await screen.findByLabelText('Lowest base salary')).toBeTruthy();
    expect(screen.queryByText('No jobs yet')).toBeNull();
  });

  it('Pass shows an Undo toast; Undo takes the move back and the row returns to the Inbox', async () => {
    const jobs = [job(1, { company: 'Acme' }), job(2)];
    const patches: unknown[] = [];
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs, noProfile: false, rejected: [], line: 5 })),
      http.patch('*/api/jobs/1/status', async ({ request }) => {
        const b = (await request.json()) as { status: JobSummary['status'] };
        patches.push(b);
        jobs[0] = { ...jobs[0], status: b.status };
        return HttpResponse.json({ eventId: 9 });
      }),
      http.post('*/api/jobs/1/status/undo', async ({ request }) => {
        patches.push(await request.json());
        jobs[0] = { ...jobs[0], status: 'ingested' };
        return HttpResponse.json({});
      }),
    );
    renderApp();
    const row = await screen.findByText('Acme');
    fireEvent.click(within(row.closest('article') as HTMLElement).getByRole('button', { name: 'Pass on Acme' }));
    expect(await screen.findByText('Passed on Acme.')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Inbox 1' })).toBeTruthy());
    expect(screen.queryByText('Acme')).toBeNull();
    // This toast's Undo: an earlier test's toast may still be up.
    fireEvent.click(within(screen.getByText('Passed on Acme.').closest('[data-message-bar]') as HTMLElement).getByRole('button', { name: /^Undo/ }));
    await waitFor(() => expect(patches).toEqual([{ status: 'done', from: 'ingested', outcome: 'Abandoned' }, { eventId: 9 }]));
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
    const sheet = await pane();
    await within(sheet).findByText('Acme copy');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Acme - Engineer' }));
    expect(await within(await pane()).findByText('Acme')).toBeTruthy();
  });

  it('the Inbox list is in the address: Back and Forward step through the lists, and an old section anchor lands on its list', async () => {
    serve({ jobs: [job(1), job(2, { status: 'done', company: 'Zed' })], rejected: [entry(2)] });
    window.history.replaceState(null, '', '/#inbox-rejected');
    renderApp();
    const pressed = () => screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent);
    await screen.findByText('Zed');
    expect(pressed()).toEqual(['Filtered 1']);
    expect(window.location.search).toBe('?list=filtered');
    expect(window.location.hash).toBe(''); // used once: left there, a reload would jump back
    fireEvent.click(screen.getByRole('button', { name: 'Snoozed' }));
    await waitFor(() => expect(window.location.search).toBe('?list=snoozed'));
    await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 20)); });
    await waitFor(() => expect(pressed()).toEqual(['Filtered 1']));
    await act(async () => { window.history.forward(); await new Promise((r) => setTimeout(r, 20)); });
    await waitFor(() => expect(pressed()).toEqual(['Snoozed']));
  });
  it('an old anchor seen on another page, or set while the app is open, is taken out of the address and acts once', async () => {
    serve({ jobs: [job(1), job(2, { status: 'done', company: 'Zed' })], rejected: [entry(2)] });
    window.history.replaceState(null, '', '/?tab=board#inbox-snoozed');
    renderApp();
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(window.location.search).toBe('?tab=board');
    fireEvent.mouseDown(await screen.findByRole('tab', { name: /^Inbox/ }), { button: 0 });
    await waitFor(() => expect(window.location.search).toBe('?list=snoozed'));
    await act(async () => { window.location.hash = '#inbox-rejected'; await new Promise((r) => setTimeout(r, 20)); });
    await waitFor(() => expect(window.location.search).toBe('?list=filtered'));
    expect(window.location.hash).toBe('');
  });

  describe('a closed post', () => {
    const closed = (jobId: number, unseen = false) => ({ jobId, eventId: 100 + jobId, at: '2026-11-20T10:00:00.000Z', reason: { code: 'gone', status: 404 }, unseen });
    const jobs = [job(1), job(2, { status: 'done', company: 'Zed' })];

    it('counts as Filtered everywhere: the address of a link, the counts and the search', async () => {
      serve({ jobs, closed: [closed(2)] });
      window.history.replaceState(null, '', '/?job=2');
      renderApp();
      await waitFor(() => expect(window.location.search).toBe('?list=filtered&job=2'));
      expect(screen.getByRole('button', { name: 'Filtered 1' })).toBeTruthy();
      fireEvent.change(await findBox(), { target: { value: 'zed' } });
      expect(results().getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Filtered 1']);
    });

    it('Undo of a Move to Inbox made on its row returns to it in Filtered', async () => {
      let back = false;
      localStorage.clear(); // "After you decide" is the next job: an earlier test may have chosen Stay
      server.use(
        http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, jobs: back ? [jobs[0], job(2, { company: 'Zed' })] : jobs, ...(!back && { closed: [closed(2)] }) })),
        http.post('*/api/jobs/2/move-back', () => { back = true; return HttpResponse.json({ eventId: 9 }); }),
        http.post('*/api/jobs/2/move-back/undo', () => { back = false; return HttpResponse.json({}); }),
      );
      window.history.replaceState(null, '', '/?list=filtered&job=2');
      renderApp();
      fireEvent.click(await screen.findByRole('button', { name: 'Move to Inbox: Zed' }));
      await screen.findByRole('heading', { name: 'Nothing filtered out' });
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      expect((await screen.findByRole('button', { name: 'Filtered 1' })).getAttribute('aria-pressed')).toBe('true');
      await act(() => new Promise<void>((r) => setTimeout(r, 200)));
      expect(window.location.search).toBe('?list=filtered&job=2');
    });

    it('the line counts listed jobs only, and Sign in opens Accounts', async () => {
      serve({ jobs: [...jobs, job(3, { status: 'done', archived: true })], closed: [closed(2, true), closed(3, true)], linkedinUnchecked: 2 });
      server.use(http.post('*/api/post-check/seen', () => HttpResponse.json({})));
      integrations();
      renderApp();
      expect(await screen.findByText('1 post closed.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss notice' }));
      expect(screen.queryByText(/posts? closed\./)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to LinkedIn' }));
      await waitFor(() => expect(screen.getByRole('button', { name: /^Accounts/ }).getAttribute('aria-current')).toBe('page'));
    });

    it.each([
      ['the Inbox\'s "Sign in"', () => screen.getByRole('button', { name: 'Sign in to LinkedIn' }), 'integrations'],
      ['the profile menu', async () => { fireEvent.keyDown(profileButton(), { key: 'Enter' }); return screen.findByRole('menuitem', { name: /Profile & settings/ }); }, 'scoring'],
      ['the profile menu (after an earlier "Sign in" visit)', async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Sign in to LinkedIn' }));
        await screen.findByRole('navigation', { name: 'Settings pages' });
        fireEvent.mouseDown(screen.getByRole('tab', { name: /^Inbox/ }), { button: 0 });
        await screen.findByRole('button', { name: 'Sign in to LinkedIn' });
        fireEvent.keyDown(profileButton(), { key: 'Enter' });
        return screen.findByRole('menuitem', { name: /Profile & settings/ });
      }, 'scoring'],
    ])('a second press on the Settings list right after %s opened it', async (_n, find, after) => {
      serve({ jobs, closed: [], linkedinUnchecked: 2 });
      integrations();
      renderApp();
      await screen.findByRole('button', { name: 'Sign in to LinkedIn' });
      const opener = await find();
      fireEvent.pointerDown(opener, { clientX: 500, clientY: 500 });
      fireEvent.click(opener);
      const list = await screen.findByRole('navigation', { name: 'Settings pages' });
      fireEvent.click(within(list).getByRole('button', { name: /^Scoring/ }), { detail: 1 });
      // Held: still where "Sign in" went. Any other way in, the press is taken.
      await waitFor(() => expect(list.querySelector('[aria-current="page"]')!.getAttribute('data-page')).toBe(after));
    });

    it.each([
      [24, 'Copies and closed posts appear here.'],
      [null, 'Copies appear here.'],
      [undefined, 'Jobs that score below your line of 5 are listed here, so you can check them.'],
    ])('the empty Filtered list reads the profile: check every %s hours', async (closedEveryHours, words) => {
      serve({ jobs: [job(1)] });
      server.use(http.get('*/api/profile', () => HttpResponse.json({ preferences: {}, resumeFile: null, resumeImportedAt: null, version: 1, staleCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, apply: {}, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10, toolCalls: 8, closedEveryHours })));
      renderApp();
      fireEvent.click(await screen.findByRole('button', { name: 'Filtered' }));
      expect(await screen.findByText(words)).toBeTruthy();
    });
  });

  describe('a post that closes under the open job', () => {
    const closed = (jobId: number) => ({ jobId, eventId: 100 + jobId, at: new Date().toISOString(), reason: { code: 'gone', status: 404 }, unseen: true });
    const ids = [1, 2, 3];
    /** The jobs as the server has them: `gone` closed by a check, `kept` answered. */
    let gone: number[], kept: number[], reads: number[];
    beforeEach(() => {
      gone = []; kept = []; reads = []; localStorage.clear();
      const state = (id: number) => (gone.includes(id) || kept.includes(id) ? { status: 'done' as const, outcome: 'Abandoned' as const } : {});
      server.use(
        http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, jobs: ids.map((id) => job(id, { score: 9 - id, ...state(id) })), closed: gone.map(closed) })),
        http.get('*/api/jobs/:id', ({ params }) => { reads.push(Number(params.id)); return HttpResponse.json(detail(Number(params.id), state(Number(params.id)))); }),
        http.post('*/api/post-check/seen', () => HttpResponse.json({})),
        http.post('*/api/jobs/rejected/ok', () => { kept = [...gone]; gone = []; return HttpResponse.json({}); }),
        http.post('*/api/jobs/rejected/ok/undo', () => { gone = [...kept]; kept = []; return HttpResponse.json({}); }),
      );
    });
    const check = async (...of: number[]) => { gone = of; await act(() => qc.invalidateQueries({ queryKey: ['jobs'] })); };
    const bar = (id: number) => screen.getByRole('toolbar', { name: `Actions for Co${id}` });
    const buttons = (id: number) => [...bar(id).querySelectorAll('[data-bar-row] button')].map((b) => b.textContent!.replace(/[A-Z]$/, ''));
    const spoken = () => screen.getAllByRole('status').find((e) => e.textContent === copy.closedPost.announce);
    const open = async (path: string, id: number) => {
      window.history.replaceState(null, '', path);
      renderApp();
      await screen.findByRole('toolbar', { name: `Actions for Co${id}` });
    };
    const rows = () => [...document.querySelectorAll('article[data-job-id]')].map((r) => Number(r.getAttribute('data-job-id')));

    it('the list, the job and its buttons stay; the note and one spoken line say it', async () => {
      await open('/?job=2', 2);
      const before = buttons(2);
      expect(spoken()).toBeUndefined();
      const times = () => reads.filter((id) => id === 2).length;
      const before2 = times();
      await check(2);
      await waitFor(() => expect(rows()).toEqual([1, 3]));
      expect(screen.getByRole('button', { name: 'To decide 2' }).getAttribute('aria-pressed')).toBe('true');
      expect(window.location.search).toBe('?job=2');
      expect(buttons(2)).toEqual(before);
      expect(document.querySelector('[data-closed-note]')!.textContent).toContain('Post closed.');
      expect(screen.getByText('2 of 3')).toBeTruthy();
      const line = spoken()!.firstChild;
      expect(line).toBeTruthy();
      // The job is read again, for its timeline.
      await waitFor(() => expect(times()).toBeGreaterThan(before2));
      await check(2);
      expect(spoken()!.firstChild).toBe(line);
    });

    it('the first job, shown unasked, stays too', async () => {
      await open('/', 1);
      await check(1);
      await waitFor(() => expect(rows()).toEqual([2, 3]));
      expect(buttons(1)).toContain('Pass');
      expect(spoken()).toBeTruthy();
    });

    it('once the person has gone to another job, it is only in Filtered, with Filtered\'s buttons', async () => {
      await open('/?job=2', 2);
      await check(2);
      fireEvent.click(await screen.findByRole('button', { name: 'Next job' }));
      await screen.findByRole('toolbar', { name: 'Actions for Co3' });
      expect(spoken()).toBeUndefined();
      expect(screen.getByText('2 of 2')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Filtered 1' }));
      await waitFor(() => expect(buttons(2)).toEqual(['Keep out', 'Move to Inbox']));
      // And back: To decide no longer has it.
      fireEvent.click(screen.getByRole('button', { name: 'To decide 2' }));
      await screen.findByRole('toolbar', { name: 'Actions for Co1' });
      expect(screen.queryByRole('toolbar', { name: 'Actions for Co2' })).toBeNull();
    });

    it('a list change ends it, even with the same job shown', async () => {
      await open('/?job=2', 2);
      await check(2);
      await waitFor(() => expect(spoken()).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: 'Filtered 1' }));
      await waitFor(() => expect(buttons(2)).toEqual(['Keep out', 'Move to Inbox']));
      expect(spoken()).toBeUndefined();
    });

    it('a job closed before it was opened has Filtered\'s buttons, though it was open earlier', async () => {
      await open('/?job=2', 2);
      fireEvent.click(screen.getByRole('button', { name: 'Previous job' }));
      await screen.findByRole('toolbar', { name: 'Actions for Co1' });
      await check(2);
      fireEvent.click(await screen.findByRole('button', { name: 'Filtered 1' }));
      await waitFor(() => expect(buttons(2)).toEqual(['Keep out', 'Move to Inbox']));
    });

    it('Back onto a job that has closed meanwhile shows Filtered\'s buttons, though the one left was waiting', async () => {
      await open('/?job=3', 3);
      await check(2);
      await waitFor(() => expect(rows()).toEqual([1, 3]));
      act(() => { window.history.pushState(null, '', '/?job=2'); window.dispatchEvent(new PopStateEvent('popstate')); });
      await waitFor(() => expect(buttons(2)).toEqual(['Keep out', 'Move to Inbox']));
      expect(spoken()).toBeUndefined();
    });

    it('the job stepped to is kept as the first one was', async () => {
      await open('/?job=2', 2);
      fireEvent.click(screen.getByRole('button', { name: 'Previous job' }));
      await screen.findByRole('toolbar', { name: 'Actions for Co1' });
      await check(1);
      await waitFor(() => expect(rows()).toEqual([2, 3]));
      expect(buttons(1)).toContain('Pass');
    });

    it('Pass goes on to the job that was next; Undo returns it to Filtered', async () => {
      await open('/?job=2', 2);
      await check(2);
      await waitFor(() => expect(spoken()).toBeTruthy());
      fireEvent.click(within(bar(2)).getByRole('button', { name: 'Pass' }));
      await screen.findByRole('toolbar', { name: 'Actions for Co3' });
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(window.location.search).toBe('?list=filtered&job=2'));
      await waitFor(() => expect(buttons(2)).toEqual(['Keep out', 'Move to Inbox']));
    });

    describe('the job answers before the list', () => {
      let go: () => void, held: Promise<void> | null, fails: boolean;
      beforeEach(() => {
        held = null; fails = false;
        const state = (id: number) => (gone.includes(id) || kept.includes(id) ? { status: 'done' as const, outcome: 'Abandoned' as const } : {});
        server.use(http.get('*/api/jobs', async () => {
          await held;
          if (fails) return HttpResponse.json({ message: 'No.' }, { status: 500 });
          return HttpResponse.json({ noProfile: false, rejected: [], line: 5, jobs: ids.map((id) => job(id, { score: 9 - id, ...state(id) })), closed: gone.map(closed) });
        }));
      });
      const hold = () => { held = new Promise<void>((r) => { go = r; }); };
      /** Only the open job is read; what it says is drawn. */
      const readJob = async () => {
        const times = reads.length;
        await act(() => qc.invalidateQueries({ queryKey: ['job', 2] }));
        expect(reads.length).toBeGreaterThan(times);
        await act(() => new Promise<void>((r) => setTimeout(r, 30)));
      };
      const facts = () => document.querySelector('[data-facts]')!.textContent;

      it('a closing: the buttons stay, the list is read at once, and it brings the note', async () => {
        await open('/?job=2', 2);
        const before = buttons(2);
        hold(); gone = [2];
        await readJob();
        expect(buttons(2)).toEqual(before);
        expect(facts()).not.toContain('Filtered');
        await act(async () => { go(); });
        // Nothing else asked for the list: the job's answer did.
        await waitFor(() => expect(document.querySelector('[data-closed-note]')).toBeTruthy());
        expect(buttons(2)).toEqual(before);
        expect(rows()).toEqual([1, 3]);
      });

      it('passed in another tab: it settles as soon as the list is in', async () => {
        await open('/?job=2', 2);
        hold(); kept = [2];
        await readJob();
        expect(buttons(2)).toContain('Pass');
        await act(async () => { go(); });
        await waitFor(() => expect(buttons(2)).not.toContain('Pass'));
        expect(rows()).toEqual([1, 3]);
      });

      it('the list cannot be read: the buttons stay', async () => {
        await open('/?job=2', 2);
        const before = buttons(2);
        fails = true; gone = [2];
        await readJob();
        await waitFor(() => expect(qc.getQueryState(['jobs'])!.status).toBe('error'), { timeout: 3000 });
        expect(buttons(2)).toEqual(before);
      });
    });

    it('a closing said before a search is not said again when the search goes', async () => {
      await open('/?job=2', 2);
      await check(2);
      await waitFor(() => expect(spoken()).toBeTruthy());
      const box = screen.getByLabelText('Find a job');
      fireEvent.change(box, { target: { value: 'Co' } });
      expect(spoken()).toBeUndefined();
      fireEvent.change(box, { target: { value: '' } });
      await screen.findByRole('toolbar', { name: 'Actions for Co2' });
      expect(document.querySelector('[data-closed-note]')).toBeTruthy();
      expect(spoken()).toBeUndefined();
    });

    it('a closing that comes during a search is said once the search goes', async () => {
      await open('/?job=2', 2);
      const box = screen.getByLabelText('Find a job');
      fireEvent.change(box, { target: { value: 'Co' } });
      await check(2);
      await act(() => new Promise<void>((r) => setTimeout(r, 30))); // the closing is drawn under the search
      expect(spoken()).toBeUndefined();
      fireEvent.change(box, { target: { value: '' } });
      await waitFor(() => expect(spoken()).toBeTruthy());
    });

    it('"Set follow-up" after the closing puts the job back in To decide, and its Undo clears the day', async () => {
      const patched: unknown[] = [];
      let day: string | null = null;
      server.use(
        http.patch('*/api/jobs/:id', async ({ request }) => {
          const body = (await request.json()) as { followUpOn: string | null };
          patched.push(body); day = body.followUpOn; gone = []; // the server takes the closing back
          return HttpResponse.json({});
        }),
        http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id), { ...(gone.includes(Number(params.id)) && { status: 'done', outcome: 'Abandoned' }), followUpOn: day }))),
      );
      await open('/?job=2', 2);
      await check(2);
      await waitFor(() => expect(document.querySelector('[data-closed-note]')).toBeTruthy());
      const more = within(bar(2)).getByRole('button', { name: /^More actions/ });
      fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Set follow-up' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: /^In 1 week/ }));
      await waitFor(() => expect(rows()).toEqual([1, 2, 3]));
      await waitFor(() => expect(document.querySelector('[data-closed-note]')).toBeNull());
      expect(buttons(2)).toContain('Pass');
      expect(screen.getByRole('button', { name: 'To decide 3' })).toBeTruthy();
      expect(spoken()).toBeUndefined();
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(patched).toEqual([{ followUpOn: expect.any(String), from: 'ingested' }, { followUpOn: null, from: 'ingested' }]));
      expect(buttons(2)).toContain('Pass');
    });

    /** The server's rule: a day on a job it has closed is taken only from a page that shows it in To decide, which takes the closing back. */
    const followServer = (was: string | null) => {
      const stored = { day: was };
      server.use(
        http.patch('*/api/jobs/:id', async ({ request }) => {
          const body = (await request.json()) as { followUpOn: string | null; from?: string };
          if (gone.includes(2) && body.followUpOn && body.from !== 'ingested') return HttpResponse.json({ message: 'A finished job has no follow-up.' }, { status: 400 });
          if (body.from === 'ingested') gone = [];
          stored.day = body.followUpOn;
          return HttpResponse.json({});
        }),
        http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id), { ...(gone.includes(Number(params.id)) && { status: 'done', outcome: 'Abandoned' }), followUpOn: stored.day }))),
      );
      return stored;
    };
    const inAWeek = async () => {
      const more = within(bar(2)).getByRole('button', { name: /^More actions/ });
      fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole('menuitem', { name: /^(Set follow-up$|Follow up )/ }));
      fireEvent.click(await screen.findByRole('menuitem', { name: /^In 1 week/ }));
    };

    it('a follow-up set before the page knows the post closed is taken, and the job stays in To decide', async () => {
      const stored = followServer(null);
      await open('/?job=2', 2);
      gone = [2];
      await inAWeek();
      await waitFor(() => expect(stored.day).toBeTruthy());
      expect(gone).toEqual([]);
      expect(await screen.findByRole('button', { name: 'Undo' })).toBeTruthy();
      expect(rows()).toEqual([1, 2, 3]);
      expect(buttons(2)).toContain('Pass');
      expect(screen.queryByText(/A finished job has no follow-up/)).toBeNull();
    });

    it('Undo of a date changed on a closed job puts the old one back, though the post was closed again in between', async () => {
      const stored = followServer('2099-05-05');
      await open('/?job=2', 2);
      await check(2);
      await waitFor(() => expect(document.querySelector('[data-closed-note]')).toBeTruthy());
      await inAWeek();
      await waitFor(() => expect(rows()).toEqual([1, 2, 3]));
      const undo = await screen.findByRole('button', { name: 'Undo' });
      await check(2);
      fireEvent.click(undo);
      await waitFor(() => expect(stored.day).toBe('2099-05-05'));
      expect(gone).toEqual([]);
    });

    it.each([
      ['Keep out', 'jobs/rejected/ok'],
      ['Move to Inbox', 'jobs/2/move-back'],
    ])('%s refused because another tab kept the job out: the list is read again', async (name, path) => {
      server.use(http.post(`*/api/${path}`, () => { kept = [2]; gone = []; return HttpResponse.json({ message: 'This job moved.' }, { status: 409 }); }));
      // Seen already: a "seen" sent on entry would read the list again by itself.
      server.use(http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, closed: gone.map((id) => ({ ...closed(id), at: '2026-12-01T00:00:00.000Z', unseen: false })),
        jobs: ids.map((id) => job(id, { score: 9 - id, ...((gone.includes(id) || kept.includes(id)) && { status: 'done', outcome: 'Abandoned' }) })) })));
      gone = [2];
      await open('/?list=filtered&job=2', 2);
      await waitFor(() => expect(screen.getByRole('button', { name: /^Filtered/ }).textContent).toBe('Filtered 1'));
      fireEvent.click(await within(await screen.findByRole('toolbar', { name: 'Actions for Co2' })).findByRole('button', { name }));
      await waitFor(() => expect(screen.getByRole('button', { name: /^Filtered/ }).textContent).toBe('Filtered'));
      await waitFor(() => expect(buttons(2)).not.toContain('Keep out'));
    });
  });

  it('I10: jobs rejected automatically are Done, never counted in the Inbox tab', async () => {
    serve({ jobs: [job(1), job(2, { status: 'done' }), job(3, { status: 'done' })], rejected: [entry(2), entry(3)] });
    renderApp();
    expect(await screen.findByRole('tab', { name: 'Inbox 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Filtered 2' })).toBeTruthy();
  });

  it('no research-refresh note anywhere, even for a job dismissed after a refresh', async () => {
    serve({ jobs: [job(1), job(2, { status: 'done', company: 'Zed' })], rejected: [entry(2, true)] });
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Filtered 1' }));
    await screen.findByRole('article');
    expect(document.body.textContent).not.toMatch(/research refresh lowered/);
  });

  it('the Filtered list counts only its live, listed jobs: never an archived one or an entry with no job', async () => {
    serve({ jobs: [job(1, { company: 'Acme' }), job(2, { status: 'done', company: 'Zed' }), job(3, { status: 'done', company: 'Acme two' }), job(4, { status: 'done', company: 'Acme old', archived: true })], rejected: [entry(2), entry(3), entry(4), entry(99)] });
    renderApp();
    expect(await screen.findByRole('button', { name: 'Filtered 2' })).toBeTruthy();
  });

  it('Add jobs opens the dialog from the empty screen (Board tab); adding switches to Inbox', async () => {
    serve({ jobs: [] });
    server.use(http.post('*/api/jobs', () => HttpResponse.json({ created: [{ url: 'https://a.test/1', id: 1 }], new: ['https://a.test/1'], duplicates: [], archived: [], invalid: [], repeatedInBatch: [] })));
    renderApp();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Board' }), { button: 0 });
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Board' }).getAttribute('aria-selected')).toBe('true'));
    const empty = (await screen.findByText('No jobs yet')).parentElement as HTMLElement;
    fireEvent.click(within(empty).getByRole('button', { name: 'Add jobs' }));
    fireEvent.change(await screen.findByLabelText('Job links, one on each line'), { target: { value: 'https://a.test/1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add 1 new job' }));
    await waitFor(() => expect(screen.queryByLabelText('Job links')).toBeNull());
    expect(screen.getByRole('tab', { name: /^Inbox/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('adding from the Board tab switches to Inbox and resets the text', async () => {
    serve({ jobs: [job(1)] });
    server.use(http.post('*/api/jobs', async ({ request }) => HttpResponse.json({ created: ((await request.json()) as { dryRun?: boolean }).dryRun ? [] : [{ url: 'https://a.test/1', id: 9 }], new: ['https://a.test/1'], duplicates: [], archived: [], invalid: [], repeatedInBatch: [] })));
    renderApp();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Board' }), { button: 0 });
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Board' }).getAttribute('aria-selected')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Add jobs' }));
    fireEvent.change(await screen.findByLabelText('Job links, one on each line'), { target: { value: 'https://a.test/1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add 1 new job' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Inbox/ }).getAttribute('aria-selected')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Add jobs' }));
    expect((await screen.findByLabelText('Job links, one on each line') as HTMLTextAreaElement).value).toBe('');
  });

  describe('Type it in', () => {
    const hand = () => fireEvent.mouseDown(screen.getByRole('tab', { name: 'Type it in' }), { button: 0 });
    const company = () => screen.getByLabelText('Company', { selector: 'input' }) as HTMLInputElement;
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

    it('the typed draft survives a tab switch and Esc; Cancel keeps it (I15)', async () => {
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
      expect(screen.getByRole('tab', { name: 'Type it in' }).getAttribute('aria-selected')).toBe('true');
      expect(company().value).toBe('Typed Co');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await openAdd();
      expect(company().value).toBe('Typed Co');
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
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(await within(await pane()).findByRole('button', { name: 'I applied' })).toBeTruthy();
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

    it('a save by hand says so; its Undo takes the job away and puts the typed text back in Add jobs', async () => {
      serveSave();
      const undone: unknown[] = [];
      server.use(http.post('*/api/jobs/99/manual/undo', async ({ request }) => { undone.push(await request.json()); jobs = jobs.filter((j) => j.id !== 99); saved = false; return HttpResponse.json({}); }));
      renderApp();
      await saveAcme();
      const said = await screen.findByText('Saved Acme, Hand Engineer to your Inbox.');
      await waitFor(() => expect(activeRow(99)).toBeTruthy());
      fireEvent.click(within(said.closest<HTMLElement>('[data-message-bar]')!).getByRole('button', { name: 'Undo' }));
      await screen.findByText('Acme, Hand Engineer is taken out again. What you typed is in Add jobs.');
      expect(undone).toEqual([{}]);
      await waitFor(() => expect(activeRow(99)).toBeNull());
      await openAdd();
      expect(screen.getByRole('tab', { name: 'Type it in' }).getAttribute('aria-selected')).toBe('true');
      expect(company().value).toBe('Acme');
      expect((screen.getByLabelText('Job title') as HTMLInputElement).value).toBe('Hand Engineer');
    });

    it('adding pasted links keeps a typed hand draft', async () => {
      serve({ jobs: [job(1)] });
      server.use(http.post('*/api/jobs', async ({ request }) => HttpResponse.json({ created: ((await request.json()) as { dryRun?: boolean }).dryRun ? [] : [{ url: 'https://a.test/1', id: 9 }], new: ['https://a.test/1'], duplicates: [], archived: [], invalid: [], repeatedInBatch: [] })));
      renderApp();
      await openAdd();
      hand();
      fireEvent.change(company(), { target: { value: 'Typed Co' } });
      fireEvent.mouseDown(screen.getByRole('tab', { name: 'Paste links' }), { button: 0 });
      fireEvent.change(screen.getByLabelText('Job links, one on each line'), { target: { value: 'https://a.test/1' } });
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

    it('stops looking after about a second, so a row that shows later does not take focus', async () => {
      serveSave(3); // the list lacks the job until it is asked again
      renderApp();
      await saveAcme();
      await frames(80);
      act(() => { window.dispatchEvent(new Event('focus')); });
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
    fireEvent.change(await screen.findByLabelText('Job links, one on each line'), { target: { value: 'https://x.test/1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await waitFor(() => expect(screen.queryByLabelText('Job links')).toBeNull());
    expect(await within(await pane()).findByRole('button', { name: 'I applied' })).toBeTruthy();
    expect(window.location.search).toBe('?job=1');
  });

  describe('Apply for me off', () => {
    const AT = '2026-11-28T10:47:00.000Z';
    const run = (id: number, o: object = {}) => ({ id, jobId: id, company: `Co${id}`, title: 'Engineer', score: 7, state: 'queued', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: AT, endedAt: null, jobBack: false, ...o });
    const read = (o: object = {}) => server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: false, needsYou: 0, ...o })));
    const tabs = () => within(screen.getByRole('tablist', { name: 'Main' })).getAllByRole('tab').map((t) => t.textContent);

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
      fireEvent.click(screen.getByRole('button', { name: /Co\d\s*Engineer/ }));
      expect(await screen.findByRole('button', { name: 'Yes, it was sent' })).toBeTruthy();
      expect(screen.getByText('Co5', { selector: '[data-run-company]' })).toBeTruthy();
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
      expect(screen.getByRole('tab', { name: 'Applying' }).getAttribute('aria-selected')).toBe('true'); // a loaded 0 shows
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
        http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
        http.get('*/api/apply/runs/5', () => HttpResponse.json({ ...run(5, { state: 'confirm', endedAt: AT }), control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, appliedBefore: null, savedResume: null })),
      );
      renderApp();
      fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Applying 1, 1 needs you' }), { button: 0 });
      fireEvent.click(await screen.findByRole('button', { name: /Co5/ }));
      const yes = await screen.findByRole('button', { name: 'Yes, it was sent' });
      await waitFor(() => expect(yes.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 });
      fireEvent.click(yes);
      const inbox = await screen.findByRole('tab', { name: 'Inbox 1' });
      await waitFor(() => expect(inbox.getAttribute('aria-selected')).toBe('true'));
      expect(screen.queryByRole('tab', { name: /^Applying/ })).toBeNull();
      expect(document.querySelector('article[data-job-id="1"]')).toBeTruthy();
    });

    it('a run is not opened while off, unless that run waits at "Did it go through?"', async () => {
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
      expect(screen.queryByText('Co1', { selector: '[data-run-company]' })).toBeNull();
      expect(screen.queryByRole('complementary', { name: 'Apply for me' })).toBeNull();
      cleanup();
      window.history.replaceState(null, '', '/?run=7'); // the first render, off, replaced the run link away
      read({ finished: [run(7, { state: 'confirm', jobId: 1, company: 'Co1', endedAt: AT })], needsYou: 1 });
      server.use(http.get('*/api/apply/runs/:id', ({ params }) => HttpResponse.json({ ...run(Number(params.id), { state: 'confirm', jobId: 1, company: 'Co1', endedAt: AT }), control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, appliedBefore: null, savedResume: null })));
      renderApp();
      expect(await screen.findByText('Co1', { selector: '[data-run-company]' })).toBeTruthy();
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

  it("a search run is in the address: a link opens it, and picking another replaces the entry", async () => {
    const view = (id: number, name: string) => ({ id, name, queries: '', sites: '', everyHours: null, cap: 15, nextRunAt: null, running: false, adapters: [], last: null });
    const run = (id: number, at: string) => ({ id, searchId: 2, trigger: 'manual', state: 'done', phase: null, startedAt: at, finishedAt: at, found: 0, added: 0, error: null, note: null, costUsd: null, adapters: [], aiSkipped: false, counts: { added: 0, dropped: 0, overCap: 0 } });
    serve({ jobs: [job(1)] });
    server.use(
      http.get('*/api/searches', () => HttpResponse.json({ searches: [view(1, 'First'), view(2, 'Second')] })),
      http.get('*/api/searches/:id/runs', () => HttpResponse.json({ runs: [run(8, '2026-12-02T10:00:00Z'), run(7, '2026-12-01T10:00:00Z')], olderCount: 0 })),
    );
    window.history.replaceState(null, '', '/?tab=searches&search=2&srun=7');
    renderApp();
    const row = async (name: RegExp) => screen.findByRole('button', { name });
    await waitFor(async () => expect((await row(/^Second/)).getAttribute('aria-current')).toBe('true'));
    await waitFor(() => expect(document.querySelector('[data-run="7"]')?.getAttribute('aria-current')).toBe('true'));
    expect(window.location.search).toBe('?tab=searches&search=2&srun=7');
    const before = window.history.length;
    fireEvent.click(await row(/^First/));
    await waitFor(() => expect(window.location.search).toMatch(/^\?tab=searches&search=1/));
    expect(window.history.length).toBe(before);
    window.history.replaceState(null, '', '/?tab=searches&search=2');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
    await waitFor(async () => expect((await row(/^Second/)).getAttribute('aria-current')).toBe('true'));
  });

  it("on a phone a Settings page and a search's page have the screen: the app's bars step aside", async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    try {
      serve({ jobs: [job(1)] });
      server.use(http.get('*/api/searches', () => HttpResponse.json({ searches: [] })));
      const bars = () => [document.querySelector('header')?.closest('.hidden'), screen.queryByRole('navigation', { name: 'Main' })];
      window.history.replaceState(null, '', '/?tab=settings&section=list');
      renderApp();
      await screen.findByRole('navigation', { name: 'Settings pages' });
      expect(bars()[0]).toBeNull();
      expect(bars()[1]).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /^Scoring/ }));
      await waitFor(() => expect(bars()[0]).toBeTruthy());
      expect(bars()[1]).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
      await waitFor(() => expect(bars()[0]).toBeNull());
      window.history.replaceState(null, '', '/?tab=searches');
      act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
      fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
      await waitFor(() => expect(bars()[0]).toBeTruthy());
      expect(bars()[1]).toBeNull();
    } finally {
      window.matchMedia = real;
    }
  });

  it('a scheduled run that ends before Searches was ever opened is said', async () => {
    let last: object = { at: '2026-12-01T10:00:00Z', state: 'running', added: 0 };
    let running = true;
    serve({ jobs: [job(1)] });
    server.use(http.get('*/api/searches', () => HttpResponse.json({ searches: [{ id: 1, name: 'Night', queries: '', sites: '', everyHours: 24, cap: 15, nextRunAt: null, running, adapters: [], last }] })));
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
    await waitFor(() => expect(qc.getQueryData(['searches'])).toBeTruthy());
    running = false;
    last = { at: '2026-12-01T10:00:00Z', state: 'done', added: 2 };
    await act(() => qc.invalidateQueries({ queryKey: ['searches'] }));
    expect(await screen.findByText('The search "Night" finished. 2 new jobs.')).toBeTruthy();
  });
});
