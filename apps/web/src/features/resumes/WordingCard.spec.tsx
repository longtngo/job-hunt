import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { lineOf, type WordingChange, type WordingMissing, type WordingPut, type WordingView } from '@jh/shared';
import { holdUnload } from '@/features/profile/leave';
import { COMPACT } from '@/lib/use-compact';
import { renderWithClient } from '../../test/fixtures';
import { server } from '../../test/setup';
import { spoken } from '../../test/toasts';
import { ResumesPage } from './ResumesPage';
import { BOX_TITLE } from './TermBox';

vi.mock('@/features/profile/leave', async (orig) => {
  const m = await orig<typeof import('@/features/profile/leave')>();
  return { ...m, holdUnload: vi.fn(m.holdUnload) };
});
vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const change = (id: string, old: string, text: string, o: Partial<WordingChange> = {}): WordingChange =>
  ({ id, lineId: `l-${id}`, job: null, kind: 'reworded', terms: [], plus: [], old, ai: text, text, reason: '3 jobs ask for it.', checked: null, status: 'new', ...o });
const DB = change('a', 'Ran Postgres in production.', 'Ran PostgreSQL in production.');
const LIST = change('b', 'Tools: Git', 'Tools: Git, Docker', { plus: ['Rust'], terms: ['Rust'] });
const term = (name: string, o: Partial<WordingMissing> = {}): WordingMissing => ({ term: name, key: name.toLowerCase(), spellings: [name], jobs: 5, home: 'l-b', answer: null, ...o });
const USED = { used: true as const, job: 'j1', note: '' };

/** A stand-in for the server: it echoes what a PUT says (the draft rules are the api's own spec). The one thing it adds is what
 * `typed` means: the text is the whole line. `gate`: PUTs and Approves wait for it. */
function serve(changes: WordingChange[], missing: WordingMissing[] = []) {
  const view: WordingView = {
    state: 'ready', error: null, under: null, needsMatches: false, updatedAt: 7,
    draft: { terms: [], changes, missing, jobs: 4, removed: 0 },
    doc: { v: 1, sections: [{ title: 'SKILLS', blocks: changes.map((c) => ({ kind: 'bullet' as const, text: lineOf(c), runs: [], ids: [c.lineId ?? c.id] })) }] },
    hash: 'h1', contact: null, ids: Object.fromEntries(changes.map((c) => [c.id, c.lineId ?? c.id])),
    jobs: [{ id: 'j1', title: 'Engineer', employer: 'Acme' }], lists: [{ id: 'l-b', label: 'Tools' }],
  };
  const api = {
    now: view, put: [] as WordingPut[], reads: 0, gate: null as null | Promise<void>,
    /** What the next PUTs are refused with. */
    refuse: null as null | { status: number; message: string },
  };
  server.use(
    http.get('*/api/career', () => HttpResponse.json({ on: true, state: 'done', reading: [], questions: [], unplaced: [] })),
    http.get('*/api/resumes/general', () => HttpResponse.json({ state: 'printing', career: 'done' })),
    http.get('*/api/resumes/general/wording', () => { api.reads++; return HttpResponse.json(api.now); }),
    http.put('*/api/resumes/general/wording', async ({ request }) => {
      const body = (await request.json()) as WordingPut;
      api.put.push(body);
      const refuse = api.refuse;
      await api.gate;
      if (refuse) return HttpResponse.json({ message: refuse.message }, { status: refuse.status });
      const d = api.now.draft!;
      api.now = { ...api.now, updatedAt: body.updatedAt + 1, draft: {
        ...d,
        changes: d.changes.map((c) => {
          const p = body.changes.find((x) => x.id === c.id)!;
          return { ...c, text: p.text, status: p.status, checked: p.checked,
            plus: p.typed ? [] : c.plus, ...(c.ask && { ask: { ...c.ask, ok: p.ok } }) };
        }),
        missing: d.missing.map((m) => ({ ...m, answer: body.missing.find((x) => x.term === m.term)!.answer })),
      } };
      return HttpResponse.json(api.now);
    }),
  );
  server.use(http.post('*/api/resumes/general/wording/approve', async () => { await api.gate; return HttpResponse.json({ message: 'It changed. Look again.' }, { status: 409 }); }));
  return api;
}
/** Holds the answers back until the returned call. */
const gate = (api: { gate: Promise<void> | null }) => {
  let go!: () => void;
  api.gate = new Promise<void>((r) => { go = r; });
  return async () => { api.gate = null; await act(async () => { go(); await new Promise((r) => setTimeout(r, 20)); }); };
};

const real = window.matchMedia;
afterEach(() => { window.matchMedia = real; window.history.replaceState(null, ''); });
const phone = () => { window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never; };

const open = async (changes: WordingChange[], missing?: WordingMissing[]) => {
  const api = serve(changes, missing);
  window.history.pushState({ jhWording: true }, '');
  const view = renderWithClient(<ResumesPage onCareer={vi.fn()} onProfile={vi.fn()} onInbox={vi.fn()} />);
  await screen.findByText(/^From skills/);
  return { api, ...view };
};
const press = async (el: HTMLElement, detail = 0) => { await act(async () => { fireEvent.click(el, { detail }); }); };
const card = (id: string) => within(document.querySelector<HTMLElement>(`[data-card="${id}"]`)!);
const title = (id: string) => card(id).getByRole('heading').textContent;
const words = (id: string) => document.querySelector(`[data-card="${id}"] p`)!.textContent;
const button = (id: string, name: string) => card(id).getByRole('button', { name });
const box = () => within(screen.getByRole('region', { name: BOX_TITLE }));
const badge = (name: string) => document.querySelector(`[data-title="t:${name}"]`)!.textContent;
const sent = (body: WordingPut, id: string) => body.changes.find((c) => c.id === id)!;
const type = (text: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Your words' }), { target: { value: text } });
const editorText = () => (screen.getByRole('textbox', { name: 'Your words' }) as HTMLTextAreaElement).value;
const puts = async (api: { put: unknown[] }, n: number) => { await waitFor(() => expect(api.put).toHaveLength(n)); await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const said = () => spoken.getHistory().at(-1)!;

describe('Wording cards', () => {
  it('a card shows the line with the plus term, the old words struck, and focus on nothing that acts', async () => {
    await open([DB, LIST], [term('Rust', { answer: USED })]);
    expect(words('b')).toBe('Tools: Git, Docker, Rust');
    expect(card('a').getByText('Was').parentElement!.querySelector('del')!.textContent).toBe('Postgres');
    expect(badge('Rust')).toBe('Rust addedUndo');
  });

  it('Use the old words, then the new version: status, title, badge, check mark and focus follow', async () => {
    const { api } = await open([DB, LIST], [term('Rust', { answer: USED })]);
    await press(button('b', 'Use the old words'));
    await puts(api, 1);
    expect(sent(api.put[0], 'b')).toMatchObject({ status: 'old', text: LIST.text });
    expect(sent(api.put[0], 'a')).toMatchObject({ status: 'new' });
    expect(api.put[0].missing).toEqual([{ term: 'Rust', answer: USED }]);
    expect([title('b'), words('b'), badge('Rust')]).toEqual(['Old words kept', 'Tools: Git', 'Rust: taken outUndo']);
    expect(card('b').queryByRole('button', { name: /^Checked/ })).toBeNull();
    expect(document.activeElement).toBe(card('b').getByRole('heading'));
    const messages = spoken.getHistory().length;
    await press(button('b', 'Use the new version'));
    await puts(api, 2);
    // No words of the person's were replaced.
    expect(spoken.getHistory()).toHaveLength(messages);
    expect(sent(api.put[1], 'b')).toMatchObject({ status: 'new', text: LIST.ai });
    expect([title('b'), words('b'), badge('Rust')]).toEqual(['Reworded', 'Tools: Git, Docker, Rust', 'Rust addedUndo']);
  });

  it('a second tap on what took the pressed button’s place does nothing', async () => {
    const { api } = await open([DB]);
    await press(button('a', 'Use the old words'), 1);
    await puts(api, 1);
    await press(button('a', 'Use the new version'), 1);
    expect(api.put).toHaveLength(1);
  });

  it('Edit opens the printed line; Save sends the typed words; the card says Your words', async () => {
    const { api } = await open([DB, LIST]);
    await press(button('b', 'Edit'));
    expect(editorText()).toBe('Tools: Git, Docker, Rust');
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Your words' }));
    type('Tools: Git, Make');
    await press(button('b', 'Save line'));
    await puts(api, 1);
    expect(sent(api.put[0], 'b')).toMatchObject({ text: 'Tools: Git, Make', status: 'new', typed: true });
    expect([title('b'), words('b')]).toEqual(['Your words', 'Tools: Git, Make']);
    expect(document.activeElement).toBe(card('b').getByRole('heading'));
  });

  it('an editor left as it was saves nothing, and Escape leaves only such a one', async () => {
    const { api } = await open([LIST]);
    await press(button('b', 'Edit'));
    await press(button('b', 'Save line'));
    await press(button('b', 'Edit'));
    // A space after the line is no change.
    type('Tools: Git, Docker, Rust ');
    await press(button('b', 'Save line'));
    await press(button('b', 'Edit'));
    type('Tools: Make');
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Your words' }), { key: 'Escape' });
    expect(editorText()).toBe('Tools: Make');
    type('Tools: Git, Docker, Rust');
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: 'Your words' }), { key: 'Escape' }); });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(api.put).toEqual([]);
  });

  it('Use the new version on an edited card sends the AI words, says so, and Undo puts the typed words back', async () => {
    const { api } = await open([change('a', 'Ran Postgres.', 'Ran PostgreSQL.', { text: 'Ran my database.', ai: 'Ran PostgreSQL.' })]);
    await press(button('a', 'Use the new version'));
    await puts(api, 1);
    expect(sent(api.put[0], 'a')).toMatchObject({ text: 'Ran PostgreSQL.', status: 'new' });
    expect(said().title).toBe('Your words were replaced.');
    await act(async () => { said().action!.onClick(); });
    await puts(api, 2);
    expect(sent(api.put[1], 'a')).toMatchObject({ text: 'Ran my database.', status: 'new' });
    expect(words('a')).toBe('Ran my database.');
  });

  it('Undo of the new version on a card that kept the old words says the old words came back', async () => {
    const { api } = await open([change('a', 'Ran Postgres.', 'Ran PostgreSQL.', { text: 'Ran my database.', ai: 'Ran PostgreSQL.', status: 'old' })]);
    await press(button('a', 'Use the new version'));
    await puts(api, 1);
    await act(async () => { said().action!.onClick(); });
    await puts(api, 2);
    expect(sent(api.put[1], 'a').status).toBe('old');
    await waitFor(() => expect(said().title).toBe('The old words are back.'));
    expect(title('a')).toBe('Old words kept');
  });

  it('an Undo whose line is gone sends nothing and says it could not', async () => {
    const { api } = await open([change('a', 'Ran Postgres.', 'Ran PostgreSQL.', { text: 'Ran my database.', ai: 'Ran PostgreSQL.' }), LIST]);
    await press(button('a', 'Use the new version'));
    await puts(api, 1);
    api.now = { ...api.now, draft: { ...api.now.draft!, changes: [LIST] } };
    await press(button('b', 'Use the old words'));
    await puts(api, 2);
    await act(async () => { said().action!.onClick(); });
    await waitFor(() => expect(said().title).toBe('Couldn\'t bring your words back. It changed. Look again.'));
    expect(api.put).toHaveLength(2);
  });

  it('a new line under a job is taken out and put back, never emptied', async () => {
    const { api } = await open([change('n', '', 'Moved the site.', { lineId: null, job: 'j1', ai: '' })]);
    await press(button('n', 'Take it out'));
    await puts(api, 1);
    expect(title('n')).toBe('Taken out');
    await press(button('n', 'Put it back'));
    await puts(api, 2);
    expect(sent(api.put[1], 'n')).toMatchObject({ text: 'Moved the site.', status: 'new' });
  });

  it('an open ask names its words, hides the check, and It’s right answers it', async () => {
    const { api } = await open([{ ...DB, ask: { words: ['12→40', 'Kafka'], ok: false } }]);
    expect(card('a').getByText('Check 12→40, Kafka: is it right here?')).toBeTruthy();
    expect(card('a').queryByRole('button', { name: /^Checked/ })).toBeNull();
    expect(button('a', 'Use the old words')).toBeTruthy();
    await press(button('a', 'It\'s right'));
    await puts(api, 1);
    expect(sent(api.put[0], 'a').ok).toBe(true);
    expect(card('a').queryByText(/is it right here/)).toBeNull();
    expect(button('a', 'Checked: Ran PostgreSQL in production.')).toBeTruthy();
  });

  it('a check mark holds for the exact words: editing the line unchecks it', async () => {
    const { api } = await open([DB]);
    const mark = () => button('a', 'Checked: ' + words('a'));
    mark().focus();
    await press(mark());
    await puts(api, 1);
    expect(sent(api.put[0], 'a').checked).toBe(DB.text);
    expect(mark().getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(mark());
    await press(button('a', 'Edit'));
    type('Ran a database.');
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: 'Your words' }), { key: 'Enter', ctrlKey: true }); });
    await puts(api, 2);
    expect(mark().getAttribute('aria-pressed')).toBe('false');
  });

  it('Undo of the replaced words is refused once the line has newer ones', async () => {
    const { api } = await open([change('a', 'Ran Postgres.', 'Ran PostgreSQL.', { text: 'Ran my database.', ai: 'Ran PostgreSQL.' })]);
    await press(button('a', 'Use the new version'));
    await puts(api, 1);
    const undo = said().action!;
    await act(() => new Promise((r) => setTimeout(r, 850)));
    await press(button('a', 'Edit'));
    type('My newer words.');
    await press(button('a', 'Save line'));
    await puts(api, 2);
    await act(async () => { undo.onClick(); });
    await waitFor(() => expect(said().title).toBe('Couldn\'t bring your words back. That line changed since.'));
    expect(api.put).toHaveLength(2);
  });

  it('the first words typed again over a line changed meanwhile are still saved', async () => {
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('Something else.');
    api.refuse = { status: 409, message: 'Changed in another window.' };
    api.now = { ...api.now, updatedAt: 20, draft: { ...api.now.draft!, changes: [{ ...DB, text: 'From the other window.' }] } };
    await press(button('a', 'Save line'));
    await waitFor(() => expect(card('a').getByRole('alert')).toBeTruthy());
    api.refuse = null;
    type(DB.text);
    await press(button('a', 'Save line'));
    await puts(api, 2);
    expect(sent(api.put[1], 'a').text).toBe(DB.text);
  });

  it('a 409 while new suggestions are being found says that, in the server’s words', async () => {
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    api.refuse = { status: 409, message: 'New suggestions are being found. Stop to keep working on these.' };
    await press(button('a', 'Save line'));
    await waitFor(() => expect(card('a').getByRole('alert').textContent).toBe('New suggestions are being found. Stop to keep working on these.'));
    await press(button('a', 'Cancel'));
  });

  it('a save cancelled while out says nothing to the next editor', async () => {
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    api.refuse = { status: 500, message: 'Disk full.' };
    const go = gate(api);
    await press(button('a', 'Save line'));
    await press(button('a', 'Cancel'));
    await go();
    await act(() => new Promise((r) => setTimeout(r, 850)));
    await press(button('a', 'Edit'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('typed on after a refusal, the message goes and Back tries the save again', async () => {
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('One.');
    api.refuse = { status: 500, message: 'Disk full.' };
    await press(button('a', 'Save line'));
    await waitFor(() => expect(card('a').getByRole('alert')).toBeTruthy());
    api.refuse = null;
    type('Two.');
    expect(card('a').queryByRole('alert')).toBeNull();
    await press(screen.getByRole('button', { name: 'Back to Resumes' }));
    await puts(api, 2);
    expect(sent(api.put[1], 'a').text).toBe('Two.');
  });

  it('nothing under the header can be used while Approve is out', async () => {
    const { api } = await open([DB]);
    const notes = () => screen.getByRole('complementary', { name: 'Notes' }).closest('[inert]');
    expect(notes()).toBeNull();
    const go = gate(api);
    await press(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(notes()).toBeTruthy());
    await go();
    await waitFor(() => expect(notes()).toBeNull());
  });

  it('PUT 500 keeps the typed words and says Not saved; Try again sends them', async () => {
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    api.refuse = { status: 500, message: 'Disk full.' };
    await press(button('a', 'Save line'));
    await waitFor(() => expect(card('a').getByRole('alert').textContent).toBe('Not saved: Disk full.'));
    expect(editorText()).toBe('Ran a database.');
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Your words' }));
    api.refuse = null;
    await press(button('a', 'Try again'));
    await puts(api, 2);
    expect(words('a')).toBe('Ran a database.');
  });

  it('PUT 409 keeps the typed words over the reloaded line, and the retry carries the new updatedAt', async () => {
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    api.refuse = { status: 409, message: 'Changed in another window.' };
    api.now = { ...api.now, updatedAt: 20 };
    await press(button('a', 'Save line'));
    await waitFor(() => expect(card('a').getByRole('alert').textContent).toBe('Changed in another window. Your text is kept.'));
    await waitFor(() => expect(api.reads).toBe(2));
    expect(editorText()).toBe('Ran a database.');
    api.refuse = null;
    await press(button('a', 'Try again'));
    await puts(api, 2);
    expect(api.put[1].updatedAt).toBe(20);
  });

  it('a button that is refused says why', async () => {
    const { api } = await open([DB]);
    api.refuse = { status: 400, message: 'No room.' };
    await press(button('a', 'Use the old words'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Not saved: No room.'));
  });

  it('typed words whose line is gone stay on screen until discarded', async () => {
    const { api } = await open([DB, LIST]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    api.refuse = { status: 409, message: 'It changed. Look again.' };
    api.now = { ...api.now, draft: { ...api.now.draft!, changes: [LIST] } };
    await press(button('a', 'Save line'));
    expect(await screen.findByText('This line is gone. Your text:')).toBeTruthy();
    expect(screen.getByText('Ran a database.')).toBeTruthy();
    await press(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain('Save or cancel your edit first.');
    expect(document.activeElement).toBe(document.querySelector('[data-gone="a"]'));
    await press(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByText('Ran a database.')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: '1 change' }));
  });

  it('an editor nobody typed in just goes with its line', async () => {
    const { api } = await open([DB, LIST]);
    await press(button('a', 'Edit'));
    api.now = { ...api.now, draft: { ...api.now.draft!, changes: [LIST] } };
    await press(button('b', 'Use the old words'));
    await puts(api, 1);
    await waitFor(() => expect(document.querySelector('[data-card="a"]')).toBeNull());
    expect(screen.queryByText('This line is gone. Your text:')).toBeNull();
  });

  it('another Edit saves the open editor first, and only it', async () => {
    const { api } = await open([DB, LIST]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    await press(button('b', 'Edit'));
    await puts(api, 1);
    expect(sent(api.put[0], 'a').text).toBe('Ran a database.');
    expect(sent(api.put[0], 'b').text).toBe(LIST.text);
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
  });

  it('words typed while a save is out stay in the editor', async () => {
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    act(() => { fireEvent.click(button('a', 'Save line')); });
    type('Ran two databases.');
    await puts(api, 1);
    expect(editorText()).toBe('Ran two databases.');
    // Left typed, it would be saved as the test unmounts.
    await press(button('a', 'Cancel'));
  });

  it('a second tap after Cancel or Save presses nothing that came in its place', async () => {
    const { api } = await open([DB, LIST]);
    await press(button('a', 'Edit'));
    await press(button('a', 'Cancel'), 1);
    await press(button('a', 'Use the old words'), 1);
    expect(api.put).toEqual([]);
    await act(() => new Promise((r) => setTimeout(r, 850)));
    await press(button('b', 'Edit'));
    type('Tools: Make');
    await press(button('b', 'Save line'), 1);
    await puts(api, 1);
    await press(button('b', 'Use the new version'), 1);
    expect(api.put).toHaveLength(1);
  });

  it('a letter typed and taken out again is no edit: + on that line goes on, and Approve is not held', async () => {
    const { api } = await open([LIST], [term('Agile')]);
    await press(button('b', 'Edit'));
    type('Tools: Git, Docker, Rustx');
    type('Tools: Git, Docker, Rust');
    await press(box().getByRole('button', { name: 'I have used Agile' }));
    fireEvent.change(box().getByRole('combobox'), { target: { value: 'j1' } });
    api.now = { ...api.now, draft: { ...api.now.draft!, changes: [{ ...LIST, plus: ['Rust', 'Agile'] }] } };
    api.gate = null;
    await press(box().getByRole('button', { name: 'Add to my record' }));
    await puts(api, 1);
    // Only the term was sent, and the editor follows its line.
    expect(sent(api.put[0], 'b').typed).toBeUndefined();
    await waitFor(() => expect(editorText()).toBe('Tools: Git, Docker, Rust, Agile'));
    await press(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.queryByText('Save or cancel your edit first.')).toBeNull();
  });

  it('the line as it was, typed back while a save is out, stays in the editor', async () => {
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    act(() => { fireEvent.click(button('a', 'Save line')); });
    type(DB.text);
    await puts(api, 1);
    expect(editorText()).toBe(DB.text);
    await press(button('a', 'Cancel'));
  });

  it('the Save or cancel line does not come back with a later edit', async () => {
    await open([DB]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    await press(screen.getByRole('button', { name: 'Approve' }));
    await press(button('a', 'Cancel'));
    await act(() => new Promise((r) => setTimeout(r, 850)));
    await press(button('a', 'Edit'));
    type('Ran one database.');
    expect(screen.queryByRole('alert')).toBeNull();
    await press(button('a', 'Cancel'));
  });

  it('Back pressed twice while its save is out leaves once', async () => {
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    const back = vi.spyOn(window.history, 'back');
    const b = screen.getByRole('button', { name: 'Back to Resumes' });
    act(() => { fireEvent.click(b); fireEvent.click(b); });
    await puts(api, 1);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Wording for your resume' })).toBeNull());
    expect(back).toHaveBeenCalledTimes(1);
    back.mockRestore();
  });

  it('Back saves the open editor first; refused it stays, pressed again it leaves and keeps the words', async () => {
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    api.refuse = { status: 500, message: 'Disk full.' };
    await press(screen.getByRole('button', { name: 'Back to Resumes' }));
    await waitFor(() => expect(card('a').getByRole('alert')).toBeTruthy());
    expect(api.put).toHaveLength(1);
    await press(screen.getByRole('button', { name: 'Back to Resumes' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Wording for your resume' })).toBeNull());
    // Leaving does not send a refused save again by itself.
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(api.put).toHaveLength(1);
    await act(async () => { window.history.pushState({ jhWording: true }, ''); window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(editorText()).toBe('Ran a database.');
    // Left typed, it would be saved as the test unmounts.
    await press(button('a', 'Cancel'));
  });

  it('the browser’s own Back saves the open editor', async () => {
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    await act(async () => { window.history.replaceState(null, ''); window.dispatchEvent(new PopStateEvent('popstate')); });
    await puts(api, 1);
    expect(sent(api.put[0], 'a').text).toBe('Ran a database.');
  });

  it('Approve waits for an open editor with new words', async () => {
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    await press(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.getByRole('alert').textContent).toBe('Save or cancel your edit first.');
    expect(editorText()).toBe('Ran a database.');
    expect(api.put).toEqual([]);
    // Saved: the line that asked for it goes.
    await press(button('a', 'Save line'));
    await puts(api, 1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('phone: a save refused by the switch comes back to the notes', async () => {
    phone();
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    api.refuse = { status: 500, message: 'Disk full.' };
    await press(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(card('a').getByRole('alert').textContent).toBe('Not saved: Disk full.'));
    await press(button('a', 'Cancel'));
  });

  it('phone: the switch saves the editor; Edit in the line’s sheet opens the card’s editor with the focus', async () => {
    phone();
    const { api } = await open([DB]);
    await press(button('a', 'Edit'));
    type('Ran a database.');
    await press(screen.getByRole('button', { name: 'Resume' }));
    await puts(api, 1);
    await act(async () => { fireEvent.keyDown(within(screen.getByRole('article')).getByRole('button', { name: /^Ran/ }), { key: 'Enter' }); });
    await press(within(screen.getByRole('dialog')).getByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Your words' })));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Asked-for skills box', () => {
  it('a badge per term with its job count; × says it was not used and Undo brings it back', async () => {
    const { api } = await open([DB], [term('Agile')]);
    expect(badge('Agile')).toBe('Agile 5 jobs+×');
    expect(box().getByText(/I have used it/).textContent).toBe('+ I have used it \u00a0 × I have not used it');
    await press(box().getByRole('button', { name: 'I have not used Agile' }));
    await puts(api, 1);
    expect(api.put[0].missing).toEqual([{ term: 'Agile', answer: { used: false } }]);
    expect(badge('Agile')).toBe('Agile: not usedUndo');
    expect(document.activeElement).toBe(document.querySelector('[data-title="t:Agile"]'));
    await press(box().getByRole('button', { name: 'Undo Agile' }));
    await puts(api, 2);
    expect(api.put[1].missing).toEqual([{ term: 'Agile', answer: null }]);
    expect(badge('Agile')).toBe('Agile 5 jobs+×');
  });

  it('a badge holds only its own buttons: a second tap on it does nothing, another term’s × works', async () => {
    const { api } = await open([DB], [term('Agile'), term('Go')]);
    await press(box().getByRole('button', { name: 'I have not used Agile' }), 1);
    await puts(api, 1);
    await press(box().getByRole('button', { name: 'Undo Agile' }), 1);
    await press(box().getByRole('button', { name: 'I have not used Go' }), 1);
    await puts(api, 2);
    expect(api.put[1].missing[1].answer).toEqual({ used: false });
  });

  it('an earlier not-used term has no job count and has Undo', async () => {
    await open([DB], [term('Perl', { answer: { used: false } })]);
    expect(badge('Perl')).toBe('Perl: not usedUndo');
    expect(box().queryByText(/I have used it/)).toBeNull();
  });

  it('a second tap on + does not close the form it opened', async () => {
    await open([LIST], [term('Rust')]);
    await press(box().getByRole('button', { name: 'I have used Rust' }), 1);
    await press(box().getByRole('button', { name: 'I have used Rust' }), 1);
    expect(box().getByRole('form')).toBeTruthy();
  });

  it('+ needs a job; then the term is added under its list, and Show it goes to the line', async () => {
    const { api } = await open([LIST], [term('Rust', { home: 'l-b' })]);
    await press(box().getByRole('button', { name: 'I have used Rust' }));
    expect(box().getByRole('button', { name: 'I have used Rust' }).getAttribute('aria-expanded')).toBe('true');
    await press(box().getByRole('button', { name: 'Add to my record' }));
    expect(api.put).toEqual([]);
    fireEvent.change(box().getByRole('combobox'), { target: { value: 'j1' } });
    await press(box().getByRole('button', { name: 'Add to my record' }));
    await puts(api, 1);
    expect(api.put[0].missing).toEqual([{ term: 'Rust', answer: USED }]);
    expect(box().queryByRole('form')).toBeNull();
    expect(said().title).toBe('Rust added under Tools.');
    const seen: (string | null)[] = [];
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { seen.push(this.getAttribute('data-change')); });
    await act(async () => { said().action!.onClick(); });
    expect(seen).toEqual(['b']);
    expect(document.activeElement!.getAttribute('data-change')).toBe('b');
    scroll.mockRestore();
  });

  it('with no list to go on the note is required, and the term goes under the job', async () => {
    const { api } = await open([DB], [term('Agile', { home: null })]);
    await press(box().getByRole('button', { name: 'I have used Agile' }));
    fireEvent.change(box().getByRole('combobox'), { target: { value: 'j1' } });
    await press(box().getByRole('button', { name: 'Add to my record' }));
    expect(api.put).toEqual([]);
    fireEvent.change(box().getByRole('textbox', { name: 'What did you do with it?' }), { target: { value: 'Ran stand-ups.' } });
    await press(box().getByRole('button', { name: 'Add to my record' }));
    await puts(api, 1);
    expect(api.put[0].missing[0].answer).toEqual({ used: true, job: 'j1', note: 'Ran stand-ups.' });
    expect(said().title).toBe('Agile added under Acme.');
  });

  it('+ takes the focus to the job; its words cannot change while it is sent', async () => {
    const { api } = await open([DB], [term('Agile')]);
    await press(box().getByRole('button', { name: 'I have used Agile' }));
    expect(document.activeElement).toBe(box().getByRole('combobox'));
    fireEvent.change(box().getByRole('combobox'), { target: { value: 'j1' } });
    api.refuse = { status: 500, message: 'Disk full.' };
    const go = gate(api);
    await press(box().getByRole('button', { name: 'Add to my record' }));
    await waitFor(() => expect((box().getByRole('textbox') as HTMLInputElement).readOnly).toBe(true));
    await go();
    await waitFor(() => expect((box().getByRole('textbox') as HTMLInputElement).readOnly).toBe(false));
  });

  it('a + out cannot be cancelled; typed again in a window opened meanwhile, the words outlive its answer', async () => {
    const { api } = await open([LIST], [term('Rust')]);
    const note = () => box().getByRole('textbox') as HTMLInputElement;
    await press(box().getByRole('button', { name: 'I have used Rust' }));
    fireEvent.change(box().getByRole('combobox'), { target: { value: 'j1' } });
    fireEvent.change(note(), { target: { value: 'First words' } });
    const go = gate(api);
    await press(box().getByRole('button', { name: 'Add to my record' }));
    await waitFor(() => expect(box().getByRole('button', { name: 'Cancel' }).getAttribute('aria-disabled')).toBe('true'));
    await press(screen.getByRole('button', { name: 'Back to Resumes' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Wording for your resume' })).toBeNull());
    await act(async () => { window.history.pushState({ jhWording: true }, ''); window.dispatchEvent(new PopStateEvent('popstate')); });
    await press(box().getByRole('button', { name: 'I have used Rust' }));
    // This window cannot hear how that one ends: nothing here is locked.
    expect(note().readOnly).toBe(false);
    fireEvent.change(note(), { target: { value: 'Second words' } });
    await go();
    await puts(api, 1);
    expect(note().value).toBe('Second words');
  });

  it('a line’s editor cannot be typed in while the + on that line is out', async () => {
    const { api } = await open([LIST], [term('Rust')]);
    await press(button('b', 'Edit'));
    await press(box().getByRole('button', { name: 'I have used Rust' }));
    fireEvent.change(box().getByRole('combobox'), { target: { value: 'j1' } });
    const go = gate(api);
    await press(box().getByRole('button', { name: 'Add to my record' }));
    const line = () => screen.getByRole('textbox', { name: 'Your words' }) as HTMLTextAreaElement;
    await waitFor(() => expect(line().readOnly).toBe(true));
    await go();
    await waitFor(() => expect(line().readOnly).toBe(false));
  });

  it('a + note typed and not sent stops Approve, which opens its form', async () => {
    await open([DB], [term('Agile')]);
    await press(box().getByRole('button', { name: 'I have used Agile' }));
    fireEvent.change(box().getByRole('textbox'), { target: { value: 'Ran stand-ups.' } });
    // Closed again, the words still count.
    await act(() => new Promise((r) => setTimeout(r, 850)));
    await press(box().getByRole('button', { name: 'I have used Agile' }));
    await press(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.getByRole('alert').textContent).toBe('Save or cancel your edit first.');
    expect(document.activeElement).toBe(box().getByRole('textbox'));
    await press(box().getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a + refused because the term was answered elsewhere still shows the typed note', async () => {
    const { api } = await open([DB], [term('Agile')]);
    await press(box().getByRole('button', { name: 'I have used Agile' }));
    fireEvent.change(box().getByRole('combobox'), { target: { value: 'j1' } });
    fireEvent.change(box().getByRole('textbox'), { target: { value: 'Ran stand-ups.' } });
    api.refuse = { status: 409, message: 'Changed in another window.' };
    api.now = { ...api.now, updatedAt: 20, draft: { ...api.now.draft!, missing: [term('Agile', { answer: { used: false } })] } };
    await press(box().getByRole('button', { name: 'Add to my record' }));
    await waitFor(() => expect(badge('Agile')).toBe('Agile: not usedUndo'));
    // Typing clears the refusal, not the form.
    fireEvent.change(box().getByRole('textbox'), { target: { value: 'Ran the stand-ups.' } });
    expect((box().getByRole('textbox') as HTMLInputElement).value).toBe('Ran the stand-ups.');
    await press(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.getByRole('alert').textContent).toBe('Save or cancel your edit first.');
  });

  it('+ saves the typed words of its line first; an editor nothing was typed in follows the line', async () => {
    const { api } = await open([LIST, change('c', 'Langs: PHP', 'Langs: PHP, Go')], [term('Rust'), term('Elm', { home: 'l-c' })]);
    await press(button('b', 'Edit'));
    type('Tools: Make');
    await press(box().getByRole('button', { name: 'I have used Rust' }));
    fireEvent.change(box().getByRole('combobox'), { target: { value: 'j1' } });
    await press(box().getByRole('button', { name: 'Add to my record' }));
    await puts(api, 2);
    expect(sent(api.put[0], 'b')).toMatchObject({ text: 'Tools: Make', typed: true });
    expect(api.put[0].missing[0].answer).toBeNull();
    expect(api.put[1].missing[0].answer).toEqual(USED);
    await press(button('c', 'Edit'));
    api.now = { ...api.now, draft: { ...api.now.draft!, changes: api.now.draft!.changes.map((c) => (c.id === 'c' ? { ...c, plus: ['Elm'] } : c)) } };
    await press(box().getByRole('button', { name: 'I have not used Elm' }));
    await waitFor(() => expect(editorText()).toBe('Langs: PHP, Go, Elm'));
  });

  it.each(['typed in', 'sent'])('Undo of + puts its note back in the + form; Approve leads to it once it is %s', async (how) => {
    const { api } = await open([DB, change('n', '', 'Wrote a tool.', { lineId: null, job: 'j1', ai: '', terms: ['Go'] })], [term('Go', { home: null, answer: { ...USED, note: 'Wrote a tool' } })]);
    await press(box().getByRole('button', { name: 'Undo Go' }));
    await puts(api, 1);
    await act(() => new Promise((r) => setTimeout(r, 850)));
    // Only put back, it stops no Approve: the server's answer to it is what shows.
    await press(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('It changed. Look again.'));
    await press(box().getByRole('button', { name: 'I have used Go' }));
    // As the note last read.
    expect((box().getByRole('textbox') as HTMLInputElement).value).toBe('Wrote a tool.');
    // Nobody typed it: a reload asks nothing.
    expect(vi.mocked(holdUnload)).toHaveBeenCalledWith('review:wording:term:Go', false);
    expect(vi.mocked(holdUnload)).not.toHaveBeenCalledWith('review:wording:term:Go', true);
    await act(() => new Promise((r) => setTimeout(r, 850)));
    if (how === 'typed in') fireEvent.change(box().getByRole('textbox'), { target: { value: 'Wrote two tools.' } });
    else {
      api.refuse = { status: 500, message: 'Disk full.' };
      await press(box().getByRole('button', { name: 'Add to my record' }));
      await waitFor(() => expect(box().getByRole('alert').textContent).toBe('Not saved: Disk full.'));
    }
    // Closed, its words are the person's: Approve opens it again.
    await press(box().getByRole('button', { name: 'I have used Go' }));
    await press(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain('Save or cancel your edit first.');
    expect(document.activeElement).toBe(box().getByRole('textbox'));
  });

  it('a refused + keeps the form and its words, also after it is closed and opened again', async () => {
    const { api } = await open([DB], [term('Agile', { home: null }), term('Scrum')]);
    await press(box().getByRole('button', { name: 'I have used Agile' }));
    fireEvent.change(box().getByRole('combobox'), { target: { value: 'j1' } });
    fireEvent.change(box().getByRole('textbox'), { target: { value: 'Ran stand-ups.' } });
    api.refuse = { status: 500, message: 'Disk full.' };
    await press(box().getByRole('button', { name: 'Add to my record' }));
    await waitFor(() => expect(box().getByRole('alert').textContent).toBe('Not saved: Disk full.'));
    await press(box().getByRole('button', { name: 'I have used Scrum' }));
    expect((box().getByRole('textbox') as HTMLInputElement).value).toBe('');
    await press(box().getByRole('button', { name: 'I have used Agile' }));
    expect((box().getByRole('textbox') as HTMLInputElement).value).toBe('Ran stand-ups.');
    api.refuse = { status: 409, message: 'Changed in another window.' };
    await press(box().getByRole('button', { name: 'Add to my record' }));
    await waitFor(() => expect(box().getByRole('alert').textContent).toBe('Changed in another window. Your text is kept.'));
    box().getByRole('textbox').focus();
    await press(box().getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(document.querySelector('[data-title="t:Agile"]'));
    await press(box().getByRole('button', { name: 'I have used Agile' }));
    expect((box().getByRole('textbox') as HTMLInputElement).value).toBe('');
  });

  it('Undo of + on a line with their words says so, and Edit line opens that line', async () => {
    const { api } = await open([DB, { ...LIST, plus: [], text: 'Tools: Git, Rust' }], [term('Rust', { answer: USED })]);
    api.refuse = { status: 409, message: 'That line has your words. Take Rust out there.' };
    await press(box().getByRole('button', { name: 'Undo Rust' }));
    await waitFor(() => expect(said().title).toBe('That line has your words. Take Rust out there.'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(said().action!.label).toBe('Edit line');
    await act(async () => { said().action!.onClick(); });
    expect(editorText()).toBe('Tools: Git, Rust');
    // Pressed again over typed words, it neither saves nor replaces them.
    type('Tools: Git, Make');
    await act(async () => { said().action!.onClick(); });
    expect(editorText()).toBe('Tools: Git, Make');
    expect(api.put).toHaveLength(1);
    await press(button('b', 'Cancel'));
  });
});
