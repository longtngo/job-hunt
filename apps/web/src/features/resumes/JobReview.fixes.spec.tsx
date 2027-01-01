import { notifyManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { WORDING_REFUSED, type JobResumePut, type JobResumeView, type ReviewDraft, type WordingChange } from '@jh/shared';
import { MessageBar } from '@/features/shell/MessageBar';
import { COMPACT } from '@/lib/use-compact';
import { renderWithClient } from '../../test/fixtures';
import { server } from '../../test/setup';
import { JobReview } from './JobReview';

// What the review window does when something else moves under the person (the Task 7 review, on the real API).
const change = (id: string, lineId: string | null, old: string, text: string, o: Partial<WordingChange> = {}): WordingChange =>
  ({ id, lineId, job: null, kind: 'reworded', terms: [], plus: [], old, ai: text, text, reason: 'r', checked: null, status: 'new', ...o });
const DB = change('a', 'l1', 'Ran Postgres.', 'Ran PostgreSQL.');
function viewOf(changes: WordingChange[] = [DB], o: Partial<JobResumeView> = {}, draft: Partial<ReviewDraft> = {}, lines: [string, string][] = [['l1', changes[0]?.text ?? 'x'], ['l2', 'Second.']]): JobResumeView {
  return {
    jobId: 1, company: 'Quietloom', title: 'Staff Engineer', state: 'draft', error: null, cannot: null, edited: false, approved: null, sent: null, same: null, undo: null,
    review: {
      state: 'ready', updatedAt: 7, hash: 'h1', contact: null, lists: [], jobs: [{ id: 'j1', title: 'Engineer', employer: 'Acme' }],
      draft: { terms: [], changes, missing: [], jobs: 1, removed: 0, ...draft },
      doc: { v: 1, sections: [{ title: 'EXPERIENCE', blocks: lines.map(([id, text]) => ({ kind: 'bullet' as const, text, runs: [], ids: [id] })) }] },
      ids: Object.fromEntries(changes.map((c) => [c.id, c.lineId ?? c.id])), gaps: [],
    },
    ...o,
  };
}
/** `refuse`: what the next PUT is refused with, once. `now`: what a read answers. */
function serve(first: JobResumeView) {
  const api = { now: first, put: [] as JobResumePut[], next: null as JobResumeView | null, refuse: null as string | null, pdfs: 0, gate: null as null | Promise<void> };
  server.use(
    http.get('*/api/resumes/general', () => HttpResponse.json({ state: 'ready', approvedAt: null })),
    http.get('*/api/resumes/jobs', () => HttpResponse.json([])),
    http.get('*/api/resumes/jobs/1', () => HttpResponse.json(api.now)),
    http.put('*/api/resumes/jobs/1', async ({ request }) => {
      api.put.push((await request.json()) as JobResumePut);
      await api.gate;
      if (api.next) { api.now = api.next; api.next = null; }
      const refuse = api.refuse;
      api.refuse = null;
      return refuse ? HttpResponse.json({ message: refuse }, { status: 409 }) : HttpResponse.json(api.now);
    }),
    http.get('*/api/resumes/jobs/1/pdf', () => { api.pdfs++; return HttpResponse.json({ message: 'no' }, { status: 409 }); }),
  );
  return api;
}
const open = async (view = viewOf()) => {
  const api = serve(view);
  const on = { onClose: vi.fn(), onOpen: vi.fn(), onOpenJob: vi.fn(), onCareer: vi.fn() };
  const r = renderWithClient(<><JobReview jobId={1} from={null} {...on} /><MessageBar /></>);
  await screen.findByText('Staff Engineer');
  return { api, on, ...r };
};
const press = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const editor = () => screen.getByRole('textbox', { name: 'Your words' }) as HTMLTextAreaElement;
const words = (value: string) => fireEvent.change(editor(), { target: { value } });
const lineButton = (text: string) => button(`Edit: ${text}`);
const paper = () => screen.getByRole('article', { name: 'Draft resume' });
const card = (id: string) => within(document.querySelector<HTMLElement>(`[data-card="${id}"]`)!);
const alerts = () => screen.queryAllByRole('alert').map((a) => a.textContent);
const theirs = change('t', 'l2', 'Second.', 'Second, theirs.');
const WITH_THEIRS = viewOf([DB, theirs], {}, {}, [['l1', DB.text], ['l2', theirs.text]]);
const phone = () => {
  const real = window.matchMedia;
  window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
  return () => { window.matchMedia = real; };
};

// Gone here, not after the handlers are: leaving saves what the window holds.
afterEach(async () => { cleanup(); await new Promise((r) => setTimeout(r, 30)); });

describe('an editor in the text whose line gains a change', () => {
  it('saved in another window: it stays with the words and says why; Try again saves to that change', async () => {
    const { api } = await open();
    await press(lineButton('Second.'));
    words('Mine.');
    api.next = WITH_THEIRS;
    api.refuse = WORDING_REFUSED.otherWindow;
    await press(button('Save line'));
    await waitFor(() => expect(paper().textContent).not.toContain('Edit:'));
    await settle();
    expect(editor().value).toBe('Mine.');
    expect(alerts()).toContain('Changed in another window. Your text is kept.');
    await press(button('Try again'));
    await waitFor(() => expect(api.put.at(-1)!.changes.find((c) => c.id === 't')).toMatchObject({ text: 'Mine.', status: 'new' }));
  });

  it('typed on while its own save was out: it stays, and Cancel closes it', async () => {
    const { api } = await open();
    await press(lineButton('Second.'));
    words('First go.');
    let go!: () => void;
    api.gate = new Promise<void>((r) => { go = r; });
    api.next = WITH_THEIRS;
    await press(button('Save line'));
    words('And more.');
    await act(async () => go());
    await settle();
    expect(editor().value).toBe('And more.');
    await press(button('Cancel'));
    expect(screen.queryByRole('textbox', { name: 'Your words' })).toBeNull();
  });

  it('left out in another window: it stands where the gap does', async () => {
    const { api } = await open();
    await press(lineButton('Second.'));
    words('Still here.');
    const out = change('o', 'l2', 'Second.', '', { kind: 'out' });
    const gone = viewOf([DB, out], {}, {}, [['l1', DB.text]]);
    gone.review!.gaps = [{ changeId: 'o', section: 0, index: 1 }];
    api.next = gone;
    api.refuse = WORDING_REFUSED.otherWindow;
    await press(button('Save line'));
    await settle();
    expect(within(paper()).getByRole('textbox', { name: 'Your words' })).toBeTruthy();
    expect(editor().value).toBe('Still here.');
  });

  it('a second press of a double click leaves the focus in the editor', async () => {
    await open();
    await press(lineButton('Second.'));
    expect(fireEvent.mouseDown(paper(), { detail: 2 })).toBe(false);
    expect(fireEvent.mouseDown(editor(), { detail: 2 })).toBe(true);
  });
});

describe('the window’s notices and focus', () => {
  it('after + with options the renamed badge takes the focus, though the view lands late', async () => {
    const item = { term: 'A cloud', key: 'a cloud', spellings: ['A cloud', 'AWS'], jobs: 1, home: null, answer: null, choices: ['AWS', 'GCP'] };
    const { api } = await open(viewOf([DB], {}, { missing: [item] }));
    api.next = viewOf([DB], {}, { missing: [{ ...item, term: 'AWS', answer: { used: true, job: 'j1', note: '' } }] });
    await press(button('I have used A cloud'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Which one?' }), { target: { value: 'AWS' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Where did you use it?' }), { target: { value: 'j1' } });
    fireEvent.change(screen.getByRole('textbox', { name: /What did you do/ }), { target: { value: 'Ran it.' } });
    notifyManager.setScheduler((run) => setTimeout(run, 60));
    try {
      await press(button('Add to my record'));
      await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-title="t:AWS"]')), { timeout: 2000 });
    } finally { notifyManager.setScheduler((run) => setTimeout(run, 0)); }
  });

  it('Download with words not saved is refused as Approve is, with the focus in the editor', async () => {
    const { api } = await open();
    await press(lineButton('Second.'));
    words('Not saved.');
    button('Download').focus();
    await press(button('Download'));
    await settle();
    expect([api.pdfs, alerts().includes('Save or cancel your edit first.'), document.activeElement]).toEqual([0, true, editor()]);
  });

  it('the “added” message goes when that + is undone', async () => {
    const item = { term: 'Azure', key: 'azure', spellings: ['Azure'], jobs: 1, home: null, answer: null };
    const used = { ...item, answer: { used: true as const, job: 'j1', note: 'Ran it.' } };
    const { api } = await open(viewOf([DB], {}, { missing: [item] }));
    api.next = viewOf([DB], {}, { missing: [used] });
    await press(button('I have used Azure'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Where did you use it?' }), { target: { value: 'j1' } });
    fireEvent.change(screen.getByRole('textbox', { name: /What did you do/ }), { target: { value: 'Ran it.' } });
    await press(button('Add to my record'));
    await screen.findByText('Azure added under Acme.', { selector: '[data-message-bar] *' });
    api.next = viewOf([DB], {}, { missing: [item] });
    await press(button('Undo Azure'));
    await waitFor(() => expect(screen.queryByText('Azure added under Acme.', { selector: '[data-message-bar] *' })).toBeNull());
  });

  it('“Changed in another window.” goes once a later save succeeds, from the top and from Approve', async () => {
    const { api } = await open();
    server.use(http.post('*/api/resumes/jobs/1/approve', () => HttpResponse.json({ message: WORDING_REFUSED.otherWindow }, { status: 409 })));
    await press(button('Approve'));
    api.refuse = WORDING_REFUSED.otherWindow;
    await press(card('a').getByRole('button', { name: /^Checked/ }));
    await waitFor(() => expect(alerts()).toEqual([WORDING_REFUSED.otherWindow, WORDING_REFUSED.otherWindow]));
    await press(lineButton('Second.'));
    words('Saved.');
    await press(button('Save line'));
    await waitFor(() => expect(alerts()).toEqual([]));
  });

  it('“Answer the question” goes when it is answered, and a later question does not bring it back', async () => {
    const asked = change('a', 'l1', 'Ran Postgres.', 'Ran Kafka.', { ask: { words: ['Kafka'], ok: false } });
    const { api } = await open(viewOf([asked]));
    await press(button('Approve'));
    expect(alerts()).toEqual(['Answer the question about Kafka first.']);
    api.next = viewOf([{ ...asked, ask: { words: ['Kafka'], ok: true } }]);
    await press(card('a').getByRole('button', { name: 'It\'s right' }));
    await waitFor(() => expect(alerts()).toEqual([]));
    api.next = viewOf([asked]);
    await press(card('a').getByRole('button', { name: 'Use the old words' }));
    await settle();
    expect(card('a').getByText('Check Kafka: is it right here?')).toBeTruthy();
    expect(alerts()).toEqual([]);
  });

  it.each([
    ['approved', 'This resume was approved in another window.'],
    ['none', 'This resume was deleted in another window.'],
  ] as const)('%s in another window while words are typed: the window stays, says so and shows them', async (state, said) => {
    const { api, on } = await open();
    await press(lineButton('Second.'));
    words('Do not lose me.');
    api.next = viewOf([], { state, review: null });
    api.refuse = 'It changed. Look again.';
    await press(button('Save line'));
    expect(await screen.findByText(said)).toBeTruthy();
    expect(screen.getByText('Do not lose me.')).toBeTruthy();
    expect(on.onClose).not.toHaveBeenCalled();
    await press(button('Discard'));
    expect(screen.queryByText('Do not lose me.')).toBeNull();
  });

  it('on a phone a question that opens is scrolled into sight', async () => {
    const restore = phone();
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    try {
      const { api } = await open();
      await press(button('Resume'));
      await press(lineButton('Second.'));
      words('Second 8.');
      api.next = viewOf([DB, change('q', 'l2', 'Second.', 'Second 8.', { ai: 'Second.', ask: { words: ['8'], ok: false, figure: { added: true } } as never })], {}, {}, [['l1', DB.text], ['l2', 'Second 8.']]);
      scroll.mockClear();
      await press(button('Save line'));
      await waitFor(() => expect(scroll.mock.contexts.some((el) => (el as Element).getAttribute('data-question') === 'q')).toBe(true));
    } finally { scroll.mockRestore(); restore(); }
  });

  it.each([['approved', 'This resume was approved in another window.'], ['none', 'This resume was deleted in another window.']] as const)('Approve on one %s elsewhere says so, and the window stays', async (state, said) => {
    const { api, on } = await open();
    server.use(http.post('*/api/resumes/jobs/1/approve', () => { api.now = { ...viewOf(), state, review: null }; return HttpResponse.json({ message: 'It changed. Look again.' }, { status: 409 }); }));
    await press(button('Approve'));
    await waitFor(() => expect(screen.getByText(said)).toBeTruthy());
    await settle();
    expect(on.onClose).not.toHaveBeenCalled();
  });
});
