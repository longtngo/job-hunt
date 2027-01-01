import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { WordingChange, WordingView } from '@jh/shared';
import { COMPACT } from '@/lib/use-compact';
import { renderWithClient } from '../../test/fixtures';
import { server } from '../../test/setup';
import { spoken } from '../../test/toasts';
import { ResumesPage } from './ResumesPage';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const change = (id: string, lineId: string, old: string, text: string, o: Partial<WordingChange> = {}): WordingChange =>
  ({ id, lineId, job: null, kind: 'reworded', terms: [], plus: [], old, ai: text, text, reason: '3 jobs ask for it.', checked: null, status: 'new', ...o });
const DB = change('a', 'l1', 'Ran Postgres in production.', 'Ran PostgreSQL in production.');
const CI = change('b', 'l2', 'Built the release steps.', 'Built the CI/CD pipeline release steps.', { kind: 'added' });
const block = (id: string, text: string) => ({ kind: 'bullet' as const, text, runs: [], ids: [id] });
const view = (o: Partial<WordingView> = {}, changes = [DB, CI]): WordingView => ({
  state: 'ready', error: null, under: null, needsMatches: false, updatedAt: 7,
  draft: { terms: [], changes, missing: [], jobs: 4, removed: 0 },
  doc: { v: 1, sections: [{ title: 'EXPERIENCE', blocks: [...changes.map((c) => block(c.lineId!, c.status === 'old' ? c.old : c.text)), { ...block('l9', 'Led a team of four.'), runs: [{ s: 'team', b: true as const }, { s: 'four', i: true as const }] }] }] },
  hash: 'h1', contact: { name: 'Alex Doe', city: 'Springfield', reach: '555-0100 • alex@example.com' }, ids: Object.fromEntries(changes.map((c) => [c.id, c.lineId!])), jobs: [], lists: [], ...o,
});
const CAREER = { on: true, state: 'done', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 };
const GENERAL = { state: 'printing', reason: null, action: null, check: null, hash: null, approvedAt: null, changed: false, looks: false, uploadedName: 'cv.pdf', generalName: 'AD-Resume.pdf', career: 'done' };

/** `now`: what the next read answers. `refuse`: the next Approve's refusal. */
function serve(first: WordingView) {
  const api = { now: first, reads: 0, approved: [] as unknown[], put: [] as unknown[], undone: 0, pdfs: 0, refuse: '', down: false };
  server.use(
    http.get('*/api/career', () => HttpResponse.json(CAREER)),
    http.get('*/api/resumes/general', () => HttpResponse.json(GENERAL)),
    http.get('*/api/resumes/general/wording', () => { api.reads++; return api.down ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(api.now); }),
    http.put('*/api/resumes/general/wording', async ({ request }) => {
      const body = (await request.json()) as { updatedAt: number; changes: { id: string; checked: string | null }[] };
      api.put.push(body);
      api.now = view({ updatedAt: body.updatedAt + 1 }, api.now.draft!.changes.map((c) => ({ ...c, checked: body.changes.find((p) => p.id === c.id)!.checked })));
      return HttpResponse.json(api.now);
    }),
    http.post('*/api/resumes/general/wording/approve', async ({ request }) => {
      api.approved.push(await request.json());
      if (api.refuse) return HttpResponse.json({ message: api.refuse }, { status: 409 });
      api.now = view({ state: 'approved', doc: null, hash: null });
      return HttpResponse.json(api.now);
    }),
    http.post('*/api/resumes/general/wording/undo', () => { api.undone++; api.now = view(); return HttpResponse.json(api.now); }),
    http.get('*/api/resumes/general/wording/pdf', () => { api.pdfs++; return HttpResponse.json({ message: 'no' }, { status: 409 }); }),
  );
  return api;
}
const real = window.matchMedia;
const phone = () => { window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never; };
afterEach(() => { window.matchMedia = real; window.history.replaceState(null, ''); localStorage.removeItem('jh.widths'); });

/** The window open over the Resumes page, on its own history entry. */
const open = async (first: WordingView = view()) => {
  const api = serve(first);
  window.history.pushState({ jhWording: true }, '');
  const onPage = vi.fn();
  renderWithClient(<ResumesPage onCareer={vi.fn()} onProfile={vi.fn()} onInbox={vi.fn()} onPage={onPage} />);
  await screen.findByText(/^From skills/);
  return { api, onPage };
};
const button = (name: string | RegExp) => screen.queryByRole('button', { name });
const approve = () => screen.getByRole('button', { name: 'Approve' });
const paper = () => screen.getByRole('article', { name: 'Draft resume' });
const window_ = () => screen.queryByRole('region', { name: 'Wording for your resume' });
const press = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };

describe('Wording review', () => {
  it('header: Back to Resumes, the title with the focus, the subtitle with the job count, Download, Approve', async () => {
    const { onPage } = await open();
    expect(onPage).toHaveBeenLastCalledWith('window');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Wording for your resume' }));
    expect(screen.getByText('From skills 4 jobs ask for')).toBeTruthy();
    expect(button('Download')).toBeTruthy();
    expect(approve().getAttribute('aria-disabled')).toBeNull();
    await press(button('Download')!);
    await press(screen.getByRole('menuitem', { name: 'PDF' }));
    await waitFor(() => expect(spoken.getHistory().map((m) => m.title)).toContain('no'));
    await press(button('Back to Resumes')!);
    await waitFor(() => expect(window_()).toBeNull());
    expect(onPage).toHaveBeenLastCalledWith(false);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'General resume' }));
  });

  it('the paper starts with the name and contact the view prints under', async () => {
    await open();
    expect([...paper().querySelectorAll('header > p')].map((p) => p.textContent)).toEqual(['Alex Doe', 'Springfield555-0100 • alex@example.com']);
  });

  it('a ready draft that cannot be printed says so and offers Back', async () => {
    serve(view({ doc: null, hash: null, contact: null }));
    window.history.pushState({ jhWording: true }, '');
    renderWithClient(<ResumesPage onCareer={vi.fn()} onProfile={vi.fn()} onInbox={vi.fn()} />);
    expect(await screen.findByText('Your resume cannot be shown now.')).toBeTruthy();
    await press(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(window_()).toBeNull());
  });

  it('a draft already approved has nothing to review', async () => {
    serve(view({ state: 'approved', doc: null, hash: null, contact: null }));
    window.history.pushState({ jhWording: true }, '');
    renderWithClient(<ResumesPage onCareer={vi.fn()} onProfile={vi.fn()} onInbox={vi.fn()} />);
    expect(await screen.findByText('There are no suggestions to review.')).toBeTruthy();
  });

  it('a skills row shows its label bold, as the PDF prints it, changed or not; a pair with no label does not', async () => {
    const pair = (id: string, text: string) => ({ kind: 'pair' as const, text, runs: [], ids: [id] });
    const row = change('a', 'l1', 'Databases: Postgres', 'Databases: PostgreSQL');
    await open(view({ doc: { v: 1, sections: [{ title: 'SKILLS', blocks: [pair('l1', row.text), pair('l2', 'Tools: Git: the CLI'), pair('l3', 'Git and Make'), { ...pair('l4', 'Note: not a pair'), kind: 'bullet' }] }] } }, [row]));
    expect([...paper().querySelectorAll('b')].map((b) => b.textContent)).toEqual(['Databases:', 'Tools:']);
  });

  it('a skills label the upload had in italics stays italic beside its bold, as the PDF prints it', async () => {
    const row = { kind: 'pair' as const, text: 'Tools: Git', runs: [{ s: 'Tools:', b: true as const, i: true as const }], ids: ['l1'] };
    await open(view({ doc: { v: 1, sections: [{ title: 'SKILLS', blocks: [row] }] } }, []));
    expect([...paper().querySelectorAll('b, i')].map((e) => `${e.tagName} ${e.textContent}`)).toEqual(['B Tools:', 'I Tools:']);
  });

  it('a changed line marks only its changed words, and checking it sends the whole state and takes the mark away', async () => {
    const { api } = await open(view({}, [DB, { ...CI, ask: { words: ['CI/CD'], ok: true } }]));
    expect([...paper().querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['PostgreSQL', 'CI/CD pipeline']);
    expect([...paper().querySelectorAll('b, i')].map((e) => `${e.tagName} ${e.textContent}`)).toEqual(['B team', 'I four']);
    const mark = within(paper()).getByRole('button', { name: 'Checked: Ran PostgreSQL in production.' });
    await press(mark);
    await waitFor(() => expect(mark.getAttribute('aria-pressed')).toBe('true'));
    expect(api.put.slice(0, 1)).toEqual([{ updatedAt: 7, missing: [], changes: [
      { id: 'a', text: DB.text, status: 'new', ok: false, checked: DB.text },
      { id: 'b', text: CI.text, status: 'new', ok: true, checked: null },
    ] }]);
    expect([...paper().querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['CI/CD pipeline']);
    expect(screen.getByText('2 changes, 1 of 2 checked')).toBeTruthy();
    await press(mark);
    await waitFor(() => expect(mark.getAttribute('aria-pressed')).toBe('false'));
  });

  it('Approve waits while a mark is being saved', async () => {
    await open();
    server.use(http.put('*/api/resumes/general/wording', () => new Promise<never>(() => undefined)));
    await press(within(paper()).getAllByRole('button', { name: /^Checked:/ })[0]);
    await waitFor(() => expect(approve().getAttribute('aria-disabled')).toBe('true'));
  });

  it('two marks pressed at once: the second is sent with the updatedAt the first one left', async () => {
    const { api } = await open();
    const [first, second] = within(paper()).getAllByRole('button', { name: /^Checked:/ });
    act(() => { fireEvent.click(first); fireEvent.click(second); });
    await waitFor(() => expect(api.put).toHaveLength(2));
    expect((api.put as { updatedAt: number }[]).map((b) => b.updatedAt)).toEqual([7, 8]);
  });

  it('a refused mark is said, and the view is read again', async () => {
    const { api } = await open();
    server.use(http.put('*/api/resumes/general/wording', () => HttpResponse.json({ message: 'Changed in another window.' }, { status: 409 })));
    const before = api.reads;
    await press(within(paper()).getAllByRole('button', { name: /^Checked:/ })[0]);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Changed in another window.'));
    await waitFor(() => expect(api.reads).toBe(before + 1));
  });

  it('a change kept at its old words has no mark and no check, and its card says so', async () => {
    await open(view({}, [DB, { ...CI, status: 'old' }]));
    expect(within(paper()).getAllByRole('button', { name: /^Checked:/ })).toHaveLength(1);
    expect([...screen.getByRole('list', { name: 'Changes' }).querySelectorAll('h4')].map((h) => h.textContent)).toEqual(['Reworded', 'Old words kept']);
  });

  it('an open ask refuses Approve and Download before any request, and its line has no check', async () => {
    const { api } = await open(view({}, [DB, { ...CI, checked: CI.text, ask: { words: ['CI/CD'], ok: false } }]));
    expect(screen.getByRole('heading', { name: '2 changes' })).toBeTruthy();
    await press(button('Download')!);
    expect(screen.getByRole('alert').textContent).toBe('Answer the question about CI/CD first.');
    await press(approve());
    expect([api.approved.length, api.pdfs]).toEqual([0, 0]);
    expect(within(paper()).getAllByRole('button', { name: /^Checked:/ })).toHaveLength(1);
  });

  it('Approve sends the shown updatedAt and hash, closes, toasts Approved. with Undo; Undo reopens the window', async () => {
    const { api } = await open();
    await press(approve());
    await waitFor(() => expect(window_()).toBeNull());
    expect(api.approved).toEqual([{ updatedAt: 7, hash: 'h1' }]);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'General resume' }));
    const said = spoken.getHistory().find((m) => m.title === 'Approved.')!;
    await act(async () => { said.action!.onClick(); });
    await waitFor(() => expect(window_()).toBeTruthy());
    expect(api.undone).toBe(1);
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Wording for your resume' }));
  });

  it('the draft stays on screen between the approval and the window going', async () => {
    const { api } = await open();
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
    await press(approve());
    await waitFor(() => expect(back).toHaveBeenCalled());
    expect(api.approved).toHaveLength(1);
    expect(paper()).toBeTruthy();
    back.mockRestore();
  });

  it('Back pressed while an Approve is out: the answer goes nowhere else, and still says Approved.', async () => {
    await open();
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    server.use(http.post('*/api/resumes/general/wording/approve', async () => { await held; return HttpResponse.json(view({ state: 'approved', doc: null })); }));
    const back = vi.spyOn(window.history, 'back');
    const said = spoken.getHistory().length;
    await press(approve());
    await press(button('Back to Resumes')!);
    await waitFor(() => expect(window_()).toBeNull());
    await act(async () => { release(); });
    await waitFor(() => expect(spoken.getHistory().slice(said).map((m) => m.title)).toEqual(['Approved.']));
    expect(back).toHaveBeenCalledTimes(1);
    back.mockRestore();
  });

  it('closed, the page leaves the focus alone', async () => {
    serve(view());
    renderWithClient(<ResumesPage onCareer={vi.fn()} onProfile={vi.fn()} onInbox={vi.fn()} />);
    await screen.findByRole('heading', { name: 'General resume' });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(document.activeElement).toBe(document.body);
  });

  it('Approve 409 reloads and says It changed. Look again.', async () => {
    const { api } = await open();
    api.refuse = 'It changed. Look again.';
    const before = api.reads;
    await press(approve());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('It changed. Look again.'));
    await waitFor(() => expect(api.reads).toBe(before + 1));
    expect(window_()).toBeTruthy();
  });

  it('a double press approves once', async () => {
    const { api } = await open();
    await act(async () => { const b = approve(); fireEvent.click(b); fireEvent.click(b); });
    await waitFor(() => expect(window_()).toBeNull());
    expect(api.approved).toHaveLength(1);
  });

  it('a search under way, and a draft with nothing left, each refuse Approve with their own reason', async () => {
    const { api } = await open(view({ state: 'finding' }));
    expect(screen.getByText('New suggestions are being found. Approve waits for them.')).toBeTruthy();
    expect(approve().getAttribute('aria-disabled')).toBe('true');
    api.now = view({}, []);
    expect(await screen.findByText('There is nothing left to approve.', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'No suggestions left' })).toBeTruthy();
    expect(approve().getAttribute('aria-disabled')).toBe('true');
    expect(paper().textContent).toContain('Led a team of four.');
  });

  it('says how many suggestions were dropped since the search', async () => {
    await open(view({ draft: { ...view().draft!, removed: 2 } }));
    expect(screen.getByText('2 suggestions were for lines you changed since; removed.')).toBeTruthy();
  });

  it('a load that fails offers Try again', async () => {
    const api = serve(view());
    api.down = true;
    window.history.pushState({ jhWording: true }, '');
    renderWithClient(<ResumesPage onCareer={vi.fn()} onProfile={vi.fn()} onInbox={vi.fn()} />);
    const again = await screen.findByRole('button', { name: 'Try again' }, { timeout: 4000 });
    expect(approve().getAttribute('aria-disabled')).toBe('true');
    api.down = false;
    await press(again);
    expect(await screen.findByRole('article', { name: 'Draft resume' })).toBeTruthy();
  });

  it('phone: Side note / Resume switch and the n of m checked bar', async () => {
    phone();
    await open(view({}, [{ ...DB, checked: DB.text }, CI]));
    expect(screen.getByText('1 of 2 checked')).toBeTruthy();
    expect(screen.queryByRole('article')).toBeNull();
    await press(button('Resume')!);
    expect(paper()).toBeTruthy();
    expect(screen.queryByRole('complementary', { name: 'Notes' })).toBeNull();
  });

  it('phone: an open ask switches to Resume and scrolls to its line', async () => {
    phone();
    const seen: (string | null)[] = [];
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { seen.push(this.getAttribute('data-change')); });
    await open(view({}, [DB, { ...CI, ask: { words: ['CI/CD'], ok: false } }]));
    await press(approve());
    expect(paper()).toBeTruthy();
    expect(seen).toEqual(['b']);
    scroll.mockRestore();
  });

  it('phone: a press on a changed line opens its sheet, which takes no press from the same tap', async () => {
    phone();
    await open();
    await press(button('Resume')!);
    const line = within(paper()).getByRole('button', { name: /^Ran/ });
    await act(async () => { fireEvent.keyDown(line, { key: 'Enter' }); });
    expect(screen.getByRole('dialog', { name: 'About this line' })).toBeTruthy();
    await press(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    await press(line);
    const sheet = screen.getByRole('dialog', { name: 'About this line' });
    expect(sheet.textContent).toContain('Ran Postgres in production.');
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }), { detail: 1 }); });
    expect(screen.queryByRole('dialog')).toBeTruthy();
    // A key press is meant.
    await press(within(sheet).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('desktop: a resting mouse on a changed line shows its card, and focus stays', async () => {
    await open();
    const line = within(paper()).getByText('PostgreSQL').closest('p')!.querySelector('span')!;
    const focus = document.activeElement;
    const card = () => screen.queryByRole('group', { name: 'About this line' });
    const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
    await act(async () => { fireEvent.pointerEnter(line, { pointerType: 'mouse' }); });
    await wait(100);
    expect(card()).toBeNull();
    await wait(200);
    expect(card()!.textContent).toContain('Ran Postgres in production.');
    expect(document.activeElement).toBe(focus);
    // Into the card: it stays.
    await act(async () => { fireEvent.pointerLeave(line, { pointerType: 'mouse' }); fireEvent.pointerEnter(card()!, { pointerType: 'mouse' }); });
    await wait(300);
    expect(card()).toBeTruthy();
    await act(async () => { fireEvent.pointerLeave(card()!, { pointerType: 'mouse' }); });
    await waitFor(() => expect(card()).toBeNull());
  });

  it('the divider resizes the notes', async () => {
    await open();
    const notes = screen.getByRole('complementary', { name: 'Notes' });
    expect(notes.style.width).toBe('380px');
    fireEvent.keyDown(screen.getByRole('separator', { name: 'Width of the notes' }), { key: 'ArrowLeft' });
    expect(notes.style.width).toBe('396px');
  });
});
