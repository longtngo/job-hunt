import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { JobResumeAsked, JobResumePut, JobResumeView, ResumeDoc, ReviewDraft, WordingChange } from '@jh/shared';
import { COMPACT } from '@/lib/use-compact';
import { jobResumeKey } from '@/api/hooks';
import { testQueryClient } from '../../test/fixtures';
import { server } from '../../test/setup';
import { JobReview } from './JobReview';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

// Side-by-side and "Ask for a change" (backlog 250).
const change = (id: string, old: string, text: string, o: Partial<WordingChange> = {}): WordingChange =>
  ({ id, lineId: `l-${id}`, job: null, kind: 'reworded', terms: [], plus: [], old, ai: text, text, reason: `Why ${id}.`, checked: null, status: 'new', ...o });
const DB = change('a', 'Ran Postgres in production.', 'Ran PostgreSQL in production.');
const MOVED = change('m', 'Led the on-call rota.', 'Led the on-call rota.', { kind: 'moved', after: null });
const OUT = change('o', 'Fixed the office printer.', '', { kind: 'out' });
const ADDED = change('n', '', 'Kept the queues short.', { lineId: null, job: 'j1', kind: 'added' });
const bullet = (id: string, text: string) => ({ kind: 'bullet' as const, text, runs: [], ids: [id] });
const HEAD = { kind: 'job' as const, id: 'j1', head: { title: 'Engineer', employer: 'Acme', place: '', dates: '2020' }, lines: ['Engineer', 'Acme'] };
const docOf = (...blocks: ResumeDoc['sections'][number]['blocks']): ResumeDoc => ({ v: 1, sections: [{ title: 'EXPERIENCE', blocks: [HEAD, ...blocks] }] });
const GENERAL = docOf(bullet('l-a', DB.old), bullet('l-o', OUT.old), bullet('l-p', 'Paired with support.'), bullet('l-m', MOVED.old));

function viewOf(changes: WordingChange[] = [DB, MOVED, OUT, ADDED], o: Partial<JobResumeView> = {}, updatedAt = 7): JobResumeView {
  const text = (c: WordingChange) => (c.status === 'old' ? c.old : c.text);
  const at = (id: string) => changes.find((c) => c.id === id);
  const line = (c: WordingChange | undefined, was: WordingChange) => (c && !text(c) ? [] : [bullet(was.lineId!, c ? text(c) : was.old)]);
  return {
    jobId: 1, company: 'Quietloom', title: 'Staff Engineer', state: 'draft', error: null, cannot: null, edited: false, approved: null, sent: null, same: null, undo: null,
    review: {
      state: 'ready', updatedAt, hash: 'h1', contact: null, jobs: [], lists: [], general: GENERAL,
      draft: { terms: [], changes, missing: [], jobs: 1, removed: 0 } satisfies ReviewDraft,
      doc: docOf(...line(at('m'), MOVED), ...line(at('a'), DB), ...line(at('o'), OUT), bullet('l-p', 'Paired with support.'), ...(at('n')?.status === 'new' ? [bullet('c9', text(at('n')!))] : [])),
      ids: Object.fromEntries(changes.flatMap((c) => (c.lineId ? [[c.id, c.lineId]] : c.status === 'new' ? [[c.id, 'c9']] : []))),
      gaps: at('o')?.status === 'new' ? [{ changeId: 'o', section: 0, index: 3 }] : [],
    },
    ...o,
  };
}

function serve(view: JobResumeView) {
  const api: { now: JobResumeView; put: JobResumePut[]; asked: { updatedAt: number; text: string }[]; stops: number; answer: () => JobResumeAsked | Promise<JobResumeAsked> } = { now: view, put: [], asked: [], stops: 0, answer: () => ({ view: api.now, said: 'Changed 1 line.', show: 'a', done: true }) };
  server.use(
    http.get('*/api/resumes/general', () => HttpResponse.json({ state: 'ready', approvedAt: '2026-12-01T00:00:00Z' })),
    http.get('*/api/resumes/jobs', () => HttpResponse.json([])),
    http.get('*/api/resumes/jobs/:id', () => HttpResponse.json(api.now)),
    http.put('*/api/resumes/jobs/:id', async ({ request }) => {
      const body = (await request.json()) as JobResumePut;
      api.put.push(body);
      const changes = api.now.review!.draft!.changes.map((c) => { const p = body.changes.find((x) => x.id === c.id); return p ? { ...c, text: p.text, status: p.status, checked: p.checked } : c; });
      api.now = viewOf(changes, {}, body.updatedAt + 1);
      return HttpResponse.json(api.now);
    }),
    http.post('*/api/resumes/jobs/:id/ask', async ({ request }) => {
      api.asked.push((await request.json()) as never);
      try { return HttpResponse.json(await api.answer()); } catch { return HttpResponse.error(); }
    }),
    http.post('*/api/resumes/jobs/:id/ask/stop', () => { api.stops++; return HttpResponse.json(api.now); }),
  );
  return api;
}
let client: QueryClient;
const open = async (view = viewOf()) => {
  const api = serve(view);
  client = testQueryClient();
  render(<QueryClientProvider client={client}><JobReview jobId={1} from={null} onClose={vi.fn()} onOpen={vi.fn()} onOpenJob={vi.fn()} onCareer={vi.fn()} /></QueryClientProvider>);
  await screen.findByText('Staff Engineer');
  await screen.findByRole('textbox', { name: 'Ask for a change' });
  return api;
};
const press = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const sideBySide = async () => { await press(screen.getByRole('button', { name: 'Side-by-side' })); return screen.getByRole('table', { name: 'Side-by-side' }); };
const cells = (table: HTMLElement) => within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').map((c) => c.textContent ?? ''));
const row = (table: HTMLElement, id: string) => within(table).getAllByRole('row').find((r) => r.querySelector(`[data-change="${id}"]`))!;
const phone = () => vi.spyOn(window, 'matchMedia').mockImplementation((q) => ({ matches: q === COMPACT, addEventListener: () => undefined, removeEventListener: () => undefined }) as never);
const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Ask for a change' });
const ask = async (text: string) => { fireEvent.change(box(), { target: { value: text } }); await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }); }); await settle(); };
afterEach(() => vi.restoreAllMocks());

describe('Side-by-side', () => {
  it('has the whole general resume on the left and this job’s on the right, with why and the buttons under each change', async () => {
    await open();
    const table = await sideBySide();
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Your general resume', 'For Quietloom: 4 changes']);
    const left = cells(table).map(([l]) => l).filter((t) => t && !/^This line/.test(t) && !/^Engineer/.test(t));
    expect(left).toEqual(['EXPERIENCE', DB.old, OUT.old, 'Paired with support.', MOVED.old]);
    expect(cells(table)[2][0]).toBe('This line stands lower.');
    const a = row(table, 'a');
    expect([...a.querySelectorAll('del')].map((d) => d.textContent)).toEqual(['Postgres']);
    expect([...a.querySelectorAll('mark')].map((d) => d.textContent)).toEqual(['PostgreSQL']);
    expect(within(a).getByText('Why a.')).toBeTruthy();
    expect(within(a).getAllByRole('button').map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual(['Checked: Ran PostgreSQL in production.', 'Use the old words', 'Edit']);
    expect(within(row(table, 'm')).getByRole('button', { name: 'Move it back' })).toBeTruthy();
    expect(within(row(table, 'o')).getByText('1 line left out')).toBeTruthy();
    expect(within(row(table, 'n')).getByRole('button', { name: 'Take it out' })).toBeTruthy();
  });
  it('a press on a changed line opens nothing; Edit under it, and a press on another line, do', async () => {
    const api = await open();
    const table = await sideBySide();
    await press(within(row(table, 'a')).getByText('PostgreSQL'));
    expect(screen.queryByRole('textbox', { name: 'Your words' })).toBeNull();
    await press(within(row(table, 'a')).getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('table')).toBeTruthy();
    fireEvent.change(within(table).getByRole('textbox', { name: 'Your words' }), { target: { value: 'Ran it.' } });
    await press(within(table).getByRole('button', { name: 'Edit: Paired with support.' }));
    await settle();
    expect(api.put[0].changes[0]).toMatchObject({ id: 'a', text: 'Ran it.', typed: true });
    expect(within(table).getByRole<HTMLTextAreaElement>('textbox', { name: 'Your words' }).value).toBe('Paired with support.');
  });
  it('a check takes the marks and the tint off; the head counts it', async () => {
    await open();
    const table = await sideBySide();
    await press(within(row(table, 'a')).getByRole('button', { name: /^Checked: / }));
    await settle();
    expect(row(table, 'a').querySelector('mark')).toBeNull();
    expect(row(table, 'a').querySelector('.bg-\\[\\#eef8f1\\]')).toBeNull();
    expect(within(table).getAllByRole('columnheader')[1].textContent).toBe('For Quietloom: 4 changes, 1 of 4 checked');
  });
  it('what is taken back or out can be had again in its row', async () => {
    await open();
    const table = await sideBySide();
    for (const [id, name] of [['a', 'Use the old words'], ['n', 'Take it out'], ['o', 'Put it back']]) { await press(within(row(table, id)).getByRole('button', { name })); await settle(); }
    for (const id of ['a', 'n', 'o']) expect(within(row(table, id)).getByRole('button', { name: 'Use the new version' })).toBeTruthy();
    expect(within(row(table, 'n')).getByText('1 line taken out')).toBeTruthy();
  });
  it('a refused Approve points at the question in its row, and stays in this view', async () => {
    await open(viewOf([DB, change('p', 'Paired with support.', 'Led support.', { ask: { words: ['Led'], ok: false } })]));
    const table = await sideBySide();
    await press(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.getByText('Answer the question about Led first.')).toBeTruthy();
    expect(screen.getByRole('table')).toBe(table);
    await press(within(row(table, 'p')).getByRole('button', { name: "It's right" }));
  });
  it('on a phone: one column, this job’s, with what the line was', async () => {
    phone();
    await open();
    expect(within(screen.getByRole('group', { name: 'View' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['Side note', 'Resume', 'Side-by-side']);
    await press(screen.getByRole('button', { name: 'Side-by-side' }));
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('This line stands lower.')).toBeNull();
    const a = document.querySelector<HTMLElement>('[data-change="a"]')!.parentElement!;
    expect(within(a).getByText('Was')).toBeTruthy();
    expect(a.querySelector('del')!.textContent).toBe('Postgres');
  });
});

describe('Ask for a change', () => {
  it('sends the wish on the draft as it is; what came of it stands above the box, and Show it goes there', async () => {
    const api = await open();
    api.answer = () => { api.now = viewOf([{ ...DB, text: 'Ran PostgreSQL.', ai: 'Ran PostgreSQL.', reason: 'You asked: "Shorter"' }, MOVED, OUT, ADDED], {}, 8); return { view: api.now, said: 'Changed 1 line.', show: 'a', done: true }; };
    await ask('Shorter ');
    expect(api.asked).toEqual([{ updatedAt: 7, text: 'Shorter' }]);
    expect(screen.getByRole('status').textContent).toBe('Changed 1 line.');
    expect(box().value).toBe('');
    expect(document.querySelector('[data-card="a"]')!.textContent).toContain('You asked: "Shorter"');
    await press(screen.getByRole('button', { name: 'Show it' }));
    expect(document.activeElement).toBe(document.querySelector('p[data-change="a"]'));
  });
  it('nothing done, or no answer: the wish stays in the box with why', async () => {
    const api = await open();
    api.answer = () => ({ view: api.now, said: 'A number is not changed here. Edit the line yourself.', show: null, done: false });
    await ask('Say 83%');
    expect([box().value, screen.getByRole('status').textContent]).toEqual(['Say 83%', 'A number is not changed here. Edit the line yourself.']);
    expect(screen.queryByRole('button', { name: 'Show it' })).toBeNull();
    api.answer = () => { throw new Error('down'); };
    await ask('Say 80%');
    expect(box().value).toBe('Say 80%');
    expect(screen.getByRole('status').textContent).toMatch(/^Not sent: /);
  });
  it('while it is out: Approve is off, a line can still be saved, a second wish is not sent, Stop ends it', async () => {
    const api = await open();
    let reply!: (a: JobResumeAsked) => void;
    api.answer = () => new Promise((r) => { reply = r; });
    await ask('Shorter');
    expect(screen.getByRole('status').textContent).toBe('Changing the resume…');
    expect(screen.getByRole('button', { name: 'Approve' }).getAttribute('aria-disabled') ?? screen.getByRole<HTMLButtonElement>('button', { name: 'Approve' }).disabled).toBeTruthy();
    await ask('Another');
    expect(api.asked).toHaveLength(1);
    await press(within(document.querySelector<HTMLElement>('[data-card="a"]')!).getByRole('button', { name: 'Use the old words' }));
    await settle();
    expect(api.put).toHaveLength(1);
    await press(screen.getByRole('button', { name: 'Stop' }));
    await settle();
    expect(api.stops).toBe(1);
    // An answer with an older draft than the save's does not come back over it.
    await act(async () => { reply({ view: viewOf(), said: 'Stopped. Nothing changed.', show: null, done: false }); });
    await settle();
    expect(screen.getByRole('status').textContent).toBe('Stopped. Nothing changed.');
    expect(screen.getByRole('button', { name: 'Use the new version' })).toBeTruthy();
    expect(box().value).toBe('Another');
  });
  it('typed words on a line go first; refused, nothing is sent', async () => {
    const api = await open();
    const edit = async (text: string) => {
      await press(within(document.querySelector<HTMLElement>('[data-card="a"]')!).getByRole('button', { name: 'Edit' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Your words' }), { target: { value: text } });
    };
    await edit('Ran it.');
    await ask('Shorter');
    await waitFor(() => expect(api.asked).toEqual([{ updatedAt: 8, text: 'Shorter' }]));
    server.use(http.put('*/api/resumes/jobs/:id', () => HttpResponse.json({ message: 'That line is too long.' }, { status: 400 })));
    await edit('Ran it all.');
    await ask('Longer');
    await ask('Longer');
    expect(api.asked).toHaveLength(1);
    expect(box().value).toBe('Longer');
  });
  it('a second Enter while a typed line is still being saved sends nothing more', async () => {
    const api = await open();
    await press(within(document.querySelector<HTMLElement>('[data-card="a"]')!).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your words' }), { target: { value: 'Ran it.' } });
    fireEvent.change(box(), { target: { value: 'Shorter' } });
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }); fireEvent.keyDown(box(), { key: 'Enter' }); });
    await waitFor(() => expect(api.asked).toHaveLength(1));
    await settle();
    expect(api.asked).toHaveLength(1);
  });
  it('an answer after the draft was kept away does not bring it back', async () => {
    const api = await open();
    let reply!: (a: JobResumeAsked) => void;
    api.answer = () => new Promise((r) => { reply = r; });
    await ask('Shorter');
    api.now = viewOf(undefined, { state: 'approved', review: null });
    await act(async () => { client.setQueryData(jobResumeKey(1), api.now); });
    await act(async () => { reply({ view: viewOf(undefined, {}, 9), said: '', show: null, done: true }); });
    await settle();
    expect(client.getQueryData<JobResumeView>(jobResumeKey(1))!.state).toBe('approved');
  });
  it('one from an earlier window is still out: the box says so', async () => {
    const api = await open(viewOf(undefined, { asking: true }));
    expect(screen.getByRole('status').textContent).toBe('Changing the resume…');
    await ask('Shorter');
    expect(api.asked).toEqual([]);
  });
  it('a line break is Shift+Enter, and the wish stays through the views', async () => {
    const api = await open();
    fireEvent.change(box(), { target: { value: 'Shorter' } });
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true }); });
    await sideBySide();
    expect([api.asked, box().value]).toEqual([[], 'Shorter']);
  });
  it('on a phone it steps aside while a line is edited', async () => {
    phone();
    await open();
    await press(within(document.querySelector<HTMLElement>('[data-card="a"]')!).getByRole('button', { name: 'Edit' }));
    expect(screen.queryByRole('textbox', { name: 'Ask for a change' })).toBeNull();
    await press(screen.getByRole('button', { name: 'Cancel' }));
    expect(box()).toBeTruthy();
  });
});
