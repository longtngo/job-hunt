import { Shortcuts } from '@/features/shell/Shortcuts';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import { server } from '../../test/setup';
import { job, noLearning, renderWithClient, skillsData } from '../../test/fixtures';
import { readAfterMove } from '../detail/afterMove';
import { SettingsPage } from './SettingsPage';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const realMatchMedia = window.matchMedia;
afterEach(() => { window.matchMedia = realMatchMedia; });
const phone = () => { window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }); };

const applyData = (enabled: boolean) => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled, needsYou: 0 });
const PROFILE = { preferences: {}, resumeFile: null, resumeImportedAt: null, version: 1, staleCount: 0, unscoredCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, apply: { fullName: 'Alex Rivera' }, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10, toolCalls: 8 };

beforeEach(() => {
  localStorage.clear();
  vi.mocked(toast).mockClear();
  server.use(
    http.get('*/api/apply', () => applyData(true)),
    http.get('*/api/skills', () => HttpResponse.json(skillsData())),
    http.get('*/api/profile', () => HttpResponse.json(PROFILE)),
    http.get('*/api/apply/answers', () => HttpResponse.json([])),
    http.get('*/api/extension-pairing', () => HttpResponse.json({ code: 'jh1-1-AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8', lastUsedAt: null })), // desktop arms only
    http.get('*/api/ai/auth', () => HttpResponse.json({ loggedIn: true })),
    http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], noProfile: false })),
    http.get('*/api/learning', () => HttpResponse.json(noLearning)),
    http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: { state: 'none', at: null, readOkAt: null }, profile: null, task: null, view: 'none' } })),
  );
});

const PAGES = ['Resume and preferences', 'My skills', 'Scoring', 'What it learned', 'Application answers', 'Accounts', 'Chat and AI tools', 'App', 'Browser extension', 'Labs'];
const nav = () => screen.getByRole('navigation', { name: 'Settings pages' });
const rows = () => within(nav()).getAllByRole('button');
const rowFor = (name: string) => rows().find((b) => b.querySelector('span span')!.textContent === name)!;
const current = () => rows().filter((b) => b.getAttribute('aria-current') === 'page').map((b) => b.querySelector('span span')!.textContent);

const career = (on: boolean) => HttpResponse.json({
  on, state: 'done', error: null, reading: [], resume: { at: null }, linkedin: null, unplaced: [], news: null, added: 0, gone: 0,
  questions: [{ id: 'c1:title', kind: 'field', field: 'title', open: true, job: { id: 'c1', title: 'Engineer', employer: 'Acme' }, options: [], recommended: 'resume', why: 'x', picked: null, value: null }],
  career: { jobs: [], education: [], certifications: [], summary: [], lists: [] },
});

describe('SettingsPage', () => {
  it('shows My career, its count and the Resume card box only while Optimized resumes is on', async () => {
    server.use(http.get('*/api/career', () => career(true)));
    renderWithClient(<SettingsPage />);
    const row = await screen.findByRole('button', { name: /^My career/ });
    expect(row.textContent).toContain('1 to settle');
    expect(rows()[1]).toBe(row);
    fireEvent.click(await screen.findByRole('button', { name: 'Settle it' }));
    expect(screen.getByRole('heading', { level: 2, name: 'My career' })).toBeTruthy();
  });

  it('a link to My career falls back to the first page while off', async () => {
    let asked = 0;
    server.use(http.get('*/api/career', () => { asked++; return career(false); }));
    const onTab = vi.fn();
    renderWithClient(<SettingsPage tab="career" onTab={onTab} />);
    await waitFor(() => expect(onTab).toHaveBeenCalledWith('profile'));
    expect(screen.queryByText('What every resume you make is built from.')).toBeNull();
    expect(screen.queryByRole('button', { name: /^My career/ })).toBeNull();
    expect(asked).toBeGreaterThan(0);
    // Nor the box on the Resume card.
    renderWithClient(<SettingsPage />);
    await screen.findByLabelText('Resume file');
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByRole('button', { name: 'Settle it' })).toBeNull();
  });


  it('lists the ten pages beside the first one, which is marked current', async () => {
    renderWithClient(<SettingsPage />);
    expect(rows().map((b) => b.querySelector('span span')!.textContent)).toEqual(PAGES);
    expect(current()).toEqual(['Resume and preferences']);
    expect(await screen.findByLabelText('Resume file')).toBeTruthy();
    expect(screen.queryByText('LinkedIn profile')).toBeNull();
  });

  it.each([[false, 'LinkedIn, Greenhouse'], [true, 'LinkedIn, Greenhouse, Claude']])('the Accounts row names what its page shows: desktop app %s', async (shell, hint) => {
    let asked = false;
    server.use(
      http.get('*/api/health', () => HttpResponse.json({ ok: true, shell })),
      http.get('*/api/ai/auth', () => { asked = true; return HttpResponse.json({ loggedIn: true }); }),
    );
    renderWithClient(<SettingsPage />);
    await waitFor(() => expect(asked).toBe(shell));
    await waitFor(() => expect(rowFor('Accounts').querySelectorAll('span span')[1].textContent).toBe(hint));
  });

  it.each([[null, 'Not used yet'], ['2026-12-27T10:00:00.000Z', 'Connected']])('desktop: the extension row reads the pairing state (lastUsedAt %s)', async (lastUsedAt, note) => {
    server.use(
      http.get('*/api/health', () => HttpResponse.json({ ok: true, shell: true })),
      http.get('*/api/extension-pairing', () => HttpResponse.json({ code: 'jh1-1-AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8', lastUsedAt })),
    );
    renderWithClient(<SettingsPage />);
    const row = await screen.findByRole('button', { name: /Browser extension/ });
    await waitFor(() => expect(row.textContent).toContain(note));
    expect(row.querySelectorAll('span span')[1].className).toContain('text-muted-foreground');
  });

  it('desktop: the extension row is blank while the pairing loads, and stays blank when it fails', async () => {
    let answer!: () => void;
    const held = new Promise<void>((r) => (answer = r));
    let asked = 0;
    server.use(
      http.get('*/api/health', () => HttpResponse.json({ ok: true, shell: true })),
      http.get('*/api/extension-pairing', async () => { asked += 1; await held; return HttpResponse.json({}, { status: 500 }); }),
    );
    renderWithClient(<SettingsPage />);
    const row = await screen.findByRole('button', { name: /Browser extension/ });
    // Health has answered with a shell once the pairing request is out: the row is now in its loading state.
    await waitFor(() => expect(asked).toBe(1));
    await waitFor(() => expect(row.textContent).not.toMatch(/Send links from any page/));
    expect(row.textContent).not.toMatch(/Not used yet|Connected/);
    await act(async () => { answer(); await held; await new Promise((r) => setTimeout(r, 0)); }); // the 500 lands and renders
    expect(row.textContent).not.toMatch(/Not used yet|Connected|Send links from any page/);
  });

  it('web mode: no pairing request from the Settings list', async () => {
    let asked = 0;
    let health = 0;
    server.use(
      http.get('*/api/health', () => { health += 1; return HttpResponse.json({ ok: true, shell: false }); }),
      http.get('*/api/extension-pairing', () => { asked += 1; return HttpResponse.json({}); }),
    );
    renderWithClient(<SettingsPage />);
    const row = await screen.findByRole('button', { name: /Browser extension/ });
    await waitFor(() => expect(health).toBeGreaterThan(0)); // health answered "no shell"
    await waitFor(() => expect(row.textContent).toContain('Send links from any page')); // the web row rendered after it
    expect(asked).toBe(0);
  });

  it.each([
    ['Scoring', () => screen.findByRole('heading', { name: 'What counts most' })],
    ['What it learned', () => screen.findByText(/Rate or comment on a few jobs/)],
    ['Accounts', () => screen.findByText(/^No accounts yet/)],
    ['App', () => screen.findByLabelText('After you decide on a job')],
    ['Labs', () => screen.findByRole('switch')],
  ] as const)('%s shows its own page', async (name, shown) => {
    renderWithClient(<SettingsPage />);
    fireEvent.click(rowFor(name));
    expect(await shown()).toBeTruthy();
    expect(current()).toEqual([name]);
    expect(screen.queryByLabelText('Resume file')).toBeNull();
  });

  it('My skills stands second, under its own heading row, and Add your resume goes to the resume', async () => {
    server.use(http.get('*/api/skills', () => HttpResponse.json({ skills: [], settings: { window: 5, share: 80 }, list: { state: 'none', error: null, madeAt: null, changed: [], sources: { resume: false, linkedin: false } }, paused: false })));
    renderWithClient(<SettingsPage />);
    expect(rowFor('My skills').querySelectorAll('span span')[1].textContent).toBe('What counts in the match');
    fireEvent.click(rowFor('My skills'));
    expect(screen.getAllByRole('heading', { name: 'My skills' })).toHaveLength(1);
    fireEvent.click(await screen.findByRole('button', { name: 'Add your resume' }));
    expect(current()).toEqual(['Resume and preferences']);
  });

  it("the App's choice opens its page, and a press reports the other", async () => {
    const onTab = vi.fn();
    renderWithClient(<SettingsPage tab="apply" onTab={onTab} />);
    expect(current()).toEqual(['Application answers']);
    expect(await screen.findByRole('heading', { name: 'Apply for me' })).toBeTruthy();
    fireEvent.click(rowFor('Labs'));
    expect(onTab).toHaveBeenCalledWith('labs');
  });

  it.each([[false, 0, 'Answers you saved earlier. Essays are never saved.'], [true, 1, 'Answers you gave the agent. It uses them on the next application that asks the same thing, and tells you when it does. Essays are never saved.']])('Application answers with Apply for me enabled=%s: %s details section, and the saved answers always', async (enabled, n, hint) => {
    server.use(http.get('*/api/apply', () => applyData(enabled)));
    renderWithClient(<SettingsPage tab="apply" />);
    expect(await screen.findByText(hint)).toBeTruthy();
    await waitFor(() => expect(screen.queryAllByRole('heading', { name: 'Application details' })).toHaveLength(n));
    expect(screen.queryAllByRole('heading', { name: 'Apply for me' })).toHaveLength(n);
    expect(screen.getByRole('heading', { name: 'Saved answers' }).closest('section')?.id).toBe('saved-answers');
    if (enabled) expect((await screen.findByRole('link', { name: 'Saved answers' })).getAttribute('href')).toBe('#saved-answers');
  });

  it('a phone shows the list first; a page replaces it with its title focused, and Back returns to its row', async () => {
    phone();
    renderWithClient(<SettingsPage />);
    expect(current()).toEqual([]);
    expect(screen.queryByLabelText('Resume file')).toBeNull();
    rowFor('Scoring').focus();
    fireEvent.click(rowFor('Scoring'));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Scoring' })));
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(document.activeElement).toBe(rowFor('Scoring')));
    expect(screen.queryByRole('heading', { name: 'Scoring' })).toBeNull();
  });

  it('what links look for is there: the heading of the learned page, of the filter line and of the never-show list', async () => {
    const r = renderWithClient(<SettingsPage tab="learned" />);
    expect(document.querySelector('#learning h2')!.textContent).toBe('What it learned');
    r.unmount();
    const s = renderWithClient(<SettingsPage tab="scoring" />);
    await waitFor(() => expect(document.querySelector('#auto-dismiss h2')!.textContent).toBe('Filter out jobs for me'));
    s.unmount();
    renderWithClient(<SettingsPage />);
    await waitFor(() => expect(document.querySelector('#preferences h2')!.textContent).toBe('Never show me'));
  });

  it('before there is enough to learn from: Go to Inbox', async () => {
    const onInbox = vi.fn();
    renderWithClient(<SettingsPage tab="learned" onInbox={onInbox} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Go to Inbox' }));
    expect(onInbox).toHaveBeenCalled();
  });
});

describe('App page', () => {
  const after = () => screen.getByLabelText('After you decide on a job') as HTMLSelectElement;
  const undoOf = (label: string) => (vi.mocked(toast).mock.calls.find((c) => c[0] === `Saved: ${label}`)![1] as unknown as { undo: { run: () => Promise<unknown> } }).undo.run;

  it('After you decide opens the next job by default; a choice acts at once and Undo puts the old one back', () => {
    renderWithClient(<SettingsPage tab="app" />);
    expect(after().value).toBe('next');
    expect([...after().options].map((o) => o.text)).toEqual(['Open the next job', 'Stay on the same job', 'Close the job']);
    fireEvent.change(after(), { target: { value: 'close' } });
    expect(readAfterMove()).toBe('close');
    act(() => { void undoOf('After you decide on a job')(); });
    expect(readAfterMove()).toBe('next');
    expect(after().value).toBe('next');
  });

  it('Z after leaving the page and coming back shows the choice it put back', () => {
    const first = renderWithClient(<SettingsPage tab="app" />);
    fireEvent.change(after(), { target: { value: 'stay' } });
    first.unmount();
    renderWithClient(<SettingsPage tab="app" />);
    act(() => { void undoOf('After you decide on a job')(); });
    expect([readAfterMove(), after().value]).toEqual(['next', 'next']);
  });

  it.each([['stay'], ['close']])('a stored %s wins', (v) => {
    localStorage.setItem('jh.afterMove', JSON.stringify(v));
    renderWithClient(<SettingsPage tab="app" />);
    expect(after().value).toBe(v);
  });

  it('has a Theme drop-down and no switch for old jobs', () => {
    renderWithClient(<SettingsPage tab="app" />);
    expect([...(screen.getByLabelText('Theme') as HTMLSelectElement).options].map((o) => o.text)).toEqual(['Light', 'Dark', 'Same as system']);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText(/Show old/i)).toBeNull();
  });

  it('turns the single-letter shortcuts off with Undo, and lists them', async () => {
    renderWithClient(<><SettingsPage tab="app" /><Shortcuts /></>);
    const sw = screen.getByRole('switch', { name: 'Single-letter shortcuts' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    sw.focus(); fireEvent.click(sw);
    expect([sw.getAttribute('aria-checked'), localStorage.getItem('jh.shortcuts')]).toEqual(['false', 'off']);
    act(() => { void undoOf('Single-letter shortcuts')(); });
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
    // Taken back from elsewhere, focus lands on a heading, never on the switch a second Enter would flip.
    await waitFor(() => expect(document.activeElement?.tagName).toBe('H2'));
    fireEvent.click(screen.getByRole('button', { name: 'See all shortcuts' }));
    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy();
  });
});

describe('a rule that was switched off', () => {
  const rule = { id: 7, text: 'No agencies.', kind: 'dealbreaker', origin: 'learned', state: 'off', on: false, support: 2, moveBacks: 0, block: null, conflictWith: null, blockWhy: null, sources: [] };
  const learned = (r: object) => ({ ...noLearning, rated: 6, lessons: 6, ruleMin: 2, dealbreakers: [r] });
  const rejected = (jobId: number) => ({ jobId, eventId: 100 + jobId, score: 2, below: 5, refresh: false, at: '2026-12-01T00:00:00Z', rule: { id: 7, text: 'No agencies.', why: null, support: 2, movedBack: 0, min: 2, deleted: false } });
  const sent: string[] = [];
  beforeEach(() => {
    sent.length = 0;
    server.use(
      http.get('*/api/learning', () => HttpResponse.json(learned(rule))),
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(1), job(2), job(3, { archived: true }), job(4), job(5)], rejected: [rejected(1), rejected(2), rejected(3), { ...rejected(4), rule: { ...rejected(4).rule, id: 8 } }, { ...rejected(5), rule: undefined }], noProfile: false })),
      http.post('*/api/jobs/:id/move-back', async ({ params, request }) => { const b = (await request.json()) as { eventId: number; housekeeping?: boolean }; sent.push(`back ${params.id} ${b.eventId}${b.housekeeping ? '' : ' as an opinion'}`); return HttpResponse.json({}); }),
      http.post('*/api/jobs/:id/move-back/undo', ({ params }) => { sent.push(`undo ${params.id}`); return HttpResponse.json({}); }),
    );
  });

  it('says how many jobs it filtered are still there and brings them back, with one Undo', async () => {
    renderWithClient(<SettingsPage tab="learned" />);
    expect(await screen.findByText(/It filtered 2 jobs still in Filtered/)).toBeTruthy();
    const bring = screen.getByRole('button', { name: 'Bring them back' });
    bring.focus();
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(1), job(2)], rejected: [], noProfile: false }))); // once brought back, none is left
    fireEvent.click(bring);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Moved 2 jobs back to your Inbox', expect.anything()));
    expect(sent.sort()).toEqual(['back 1 101', 'back 2 102']); // only this rule's
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Bring/ })).toBeNull());
    expect(document.activeElement?.id).toBe('rule-7');
    (document.activeElement as HTMLElement).blur(); // the message's Undo takes the focus with it
    const undo = (vi.mocked(toast).mock.calls.at(-1)![1] as unknown as { undo: { run: () => Promise<unknown> } }).undo.run;
    act(() => { void undo(); });
    await waitFor(() => expect(sent.filter((s) => s.startsWith('undo')).sort()).toEqual(['undo 1', 'undo 2']));
    await waitFor(() => expect(document.activeElement?.id).toBe('rule-7'));
    expect(toast).toHaveBeenCalledWith('Moved 2 jobs back to Filtered'); // a message of its own: the pressed one is closing
  });

  it('a job that could not be brought back is said, and Undo takes back only the others', async () => {
    server.use(http.post('*/api/jobs/2/move-back', () => HttpResponse.json({ message: 'no' }, { status: 409 })));
    renderWithClient(<SettingsPage tab="learned" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Bring them back' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Moved 1 job back to your Inbox', expect.anything()));
    expect(toast.error).toHaveBeenCalledWith("Couldn't bring back 1 job. Try again.");
  });

  it('a rule that is on offers nothing', async () => {
    server.use(http.get('*/api/learning', () => HttpResponse.json(learned({ ...rule, state: 'rejecting', on: true }))));
    renderWithClient(<SettingsPage tab="learned" />);
    await screen.findByText('No agencies.');
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByRole('button', { name: /^Bring/ })).toBeNull();
  });
});
