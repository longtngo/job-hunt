import { act, fireEvent, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { FolderFact, FolderFactAnswer, FolderFacts, JobResumePut, JobResumeView, WordingChange } from '@jh/shared';
import { shortDateYear } from '@/lib/format';
import { COMPACT } from '@/lib/use-compact';
import { renderWithClient } from '../../test/fixtures';
import { server } from '../../test/setup';
import { spoken } from '../../test/toasts';
import { JobReview } from './JobReview';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const fact = (id: string, o: Partial<FolderFact> = {}): FolderFact =>
  ({ id, job: 'j1', text: `Built thing ${id}.`, asks: 'queues', file: { title: 'Dispatch log', folder: 'notes', day: '2025-03-04' }, answer: null, ...o });
const DB: WordingChange = { id: 'a', lineId: 'l-a', job: null, kind: 'reworded', terms: [], plus: [], old: 'Ran Postgres.', ai: 'Ran PostgreSQL.', text: 'Ran PostgreSQL.', reason: 'The post asks for it.', checked: null, status: 'new' };
const viewOf = (folders?: FolderFacts, o: Partial<JobResumeView> = {}): JobResumeView => ({
  jobId: 1, company: 'Quietloom', title: 'Staff Engineer', state: 'draft', error: null, cannot: null, edited: false, approved: null, sent: null, same: null, undo: null, folders: true,
  review: {
    state: 'ready', updatedAt: 7, hash: 'h1', contact: null, lists: [], ids: { a: 'l-a' }, gaps: [], jobs: [{ id: 'j1', title: 'Senior Engineer', employer: 'Harbor Lines' }],
    draft: { terms: [], changes: [DB], missing: [], jobs: 1, removed: 0, ...(folders && { folders }) },
    doc: { v: 1, sections: [{ title: 'EXPERIENCE', blocks: [{ kind: 'bullet', text: DB.text, runs: [], ids: ['l-a'] }] }] },
  },
  ...o,
});
const found = (...items: FolderFact[]): FolderFacts => ({ state: 'found', items });

/** A stand-in for the server. `gate` holds the writes, `hold` the reads. */
function serve(view: JobResumeView) {
  const api = { now: view, calls: [] as string[], gate: null as null | Promise<void>, hold: null as null | Promise<void>, reads: 0, refuse: false, next: null as JobResumeView | null };
  const answer = (o: (v: JobResumeView) => JobResumeView) => { api.now = o(api.now); return HttpResponse.json(api.now); };
  const draft = (v: JobResumeView, d: object, updatedAt = v.review!.updatedAt! + 1) => ({ ...v, review: { ...v.review!, updatedAt, draft: { ...v.review!.draft!, ...d } } });
  server.use(
    http.get('*/api/resumes/general', () => HttpResponse.json({ state: 'ready', approvedAt: null })),
    http.get('*/api/resumes/jobs', () => HttpResponse.json([])),
    http.get('*/api/resumes/jobs/1', async () => { api.reads++; const was = api.now; await api.hold; return HttpResponse.json(was); }),
    http.put('*/api/resumes/jobs/1', async ({ request }) => {
      const body = (await request.json()) as JobResumePut;
      api.calls.push(`put ${body.updatedAt}`);
      await api.gate;
      return answer((v) => draft(v, { changes: v.review!.draft!.changes.map((c) => ({ ...c, status: body.changes.find((x) => x.id === c.id)!.status })) }));
    }),
    http.put('*/api/resumes/jobs/1/facts/:fact', async ({ params, request }) => {
      const body = (await request.json()) as FolderFactAnswer;
      api.calls.push(`fact ${params.fact as string} ${JSON.stringify(body)}`);
      await api.gate;
      if (api.refuse) return HttpResponse.json({ message: 'Changed in another window.' }, { status: 409 });
      return answer((v) => draft(v, { folders: found(...v.review!.draft!.folders!.items.map((f) => (f.id === params.fact ? { ...f, answer: body.answer } : f))) }));
    }),
    http.post('*/api/resumes/jobs/1/facts/:act', ({ params }) => { api.calls.push(params.act as string); return answer(() => api.next!); }),
    http.post('*/api/resumes/jobs/1/approve', () => { api.calls.push('approve'); return answer((v) => ({ ...v, state: 'approved', review: null, undo: { was: 'approve', at: 11 } })); }),
  );
  return api;
}
const open = async (view: JobResumeView) => {
  const api = serve(view);
  const r = renderWithClient(<JobReview jobId={1} from={null} onClose={vi.fn()} onOpen={vi.fn()} onOpenJob={vi.fn()} onCareer={vi.fn()} />);
  await screen.findByRole('button', { name: 'Back to Quietloom' });
  await screen.findByRole('heading', { name: /change/ });
  return { api, ...r };
};
const press = async (el: HTMLElement, init?: object) => { await act(async () => { fireEvent.click(el, init); }); };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const button = (name: string | RegExp) => screen.queryByRole('button', { name });
const rowOf = (text: string) => screen.getByText(text).closest('li')!;
const gate = () => { let let_!: () => void; const p = new Promise<void>((r) => { let_ = r; }); return [p, let_] as const; };

describe('Facts from the context folders in a job’s review', () => {
  it('stand first in the notes with their job, post word and file; the header counts those not answered', async () => {
    await open(viewOf(found(fact('1'), fact('2')), { same: { jobId: 2, title: 'SRE', at: '2026-12-12T10:00:00.000Z', more: 0 } }));
    const row = rowOf('Built thing 1.');
    expect(within(row).getByText('Senior Engineer, Harbor Lines')).toBeTruthy();
    expect(within(row).getByText('The post asks for queues')).toBeTruthy();
    expect(row.textContent).toContain(`From: Dispatch lognotes, ${shortDateYear('2025-03-04T12:00:00')}`);
    const notes = screen.getByRole('complementary', { name: 'Notes' });
    expect(notes.textContent!.indexOf('In your files, not in My career')).toBeLessThan(notes.textContent!.indexOf('You already applied'));
    expect(screen.getByText('2 facts not answered')).toBeTruthy();
    expect(screen.queryByText('Staff Engineer')).toBeNull();
  });

  it('Yes: said as it goes, then done with an Undo; the focus stays on the fact and Approve waits', async () => {
    const { api } = await open(viewOf(found(fact('1'), fact('2'))));
    const [held, go] = gate();
    api.gate = held;
    await press(within(rowOf('Built thing 1.')).getByRole('button', { name: 'Yes, I did this' }));
    const row = rowOf('Built thing 1.');
    expect(within(row).getByRole('status').textContent).toBe('In My career. Adding it to this resume...');
    expect(document.activeElement).toBe(row);
    await vi.waitFor(() => expect(button('Approve')!.getAttribute('aria-disabled')).toBe('true'));
    await act(async () => { go(); });
    await settle();
    expect(within(row).getByRole('status').textContent).toBe('In My career and on this resume');
    expect(screen.getByText('1 fact not answered')).toBeTruthy();
    await press(screen.getByRole('button', { name: 'Undo: Built thing 1.' }));
    await settle();
    expect(api.calls).toEqual(['fact 1 {"updatedAt":7,"answer":"yes"}', 'fact 1 {"updatedAt":8,"answer":null}']);
    expect(within(row).getByRole('button', { name: 'Yes, I did this' })).toBeTruthy();
  });

  it('Leave it out: left out; all answered says so and the job title comes back', async () => {
    const { api } = await open(viewOf(found(fact('1'))));
    await press(screen.getByRole('button', { name: 'Leave it out' }));
    await settle();
    expect(api.calls).toEqual(['fact 1 {"updatedAt":7,"answer":"no"}']);
    expect(screen.getByText('Left out')).toBeTruthy();
    expect(screen.getByText('All answered.')).toBeTruthy();
    expect(screen.getByText('Staff Engineer')).toBeTruthy();
  });

  it('a press waits for the save before it, and is sent with that save’s time', async () => {
    const { api } = await open(viewOf(found(fact('1'))));
    const [held, go] = gate();
    api.gate = held;
    await press(within(document.querySelector<HTMLElement>('[data-card="a"]')!).getByRole('button', { name: /old|back/i }));
    await press(screen.getByRole('button', { name: 'Leave it out' }));
    await act(async () => { go(); });
    await settle();
    expect(api.calls).toEqual(['put 7', 'fact 1 {"updatedAt":8,"answer":"no"}']);
  });

  it('a refused press says so on the fact, which can be answered again', async () => {
    const { api } = await open(viewOf(found(fact('1'))));
    api.refuse = true;
    await press(screen.getByRole('button', { name: 'Yes, I did this' }));
    await settle();
    expect(within(rowOf('Built thing 1.')).getByRole('alert').textContent).toBe('Changed in another window.');
    expect(button('Yes, I did this')).toBeTruthy();
  });

  it('a press on what was just drawn is not taken', async () => {
    const { api } = await open(viewOf(found(fact('1'))));
    // By itself: the box is new under a finger.
    await press(screen.getByRole('button', { name: 'Yes, I did this' }), { detail: 1 });
    expect(api.calls).toEqual([]);
    const later = Date.now() + 5000;
    vi.spyOn(Date, 'now').mockImplementation(() => later);
    await press(screen.getByRole('button', { name: 'Leave it out' }), { detail: 1 });
    await settle();
    // By the press: the second tap of a double one lands on Undo.
    await press(screen.getByRole('button', { name: /^Undo:/ }), { detail: 1 });
    await settle();
    expect(api.calls).toEqual(['fact 1 {"updatedAt":7,"answer":"no"}']);
    vi.mocked(Date.now).mockRestore();
  });

  it('the fact under one just answered is not answered by the same double press', async () => {
    const { api } = await open(viewOf(found(fact('1'), fact('2'))));
    const later = Date.now() + 5000;
    vi.spyOn(Date, 'now').mockImplementation(() => later);
    const [held, go] = gate();
    api.gate = held;
    const leave = (text: string) => within(rowOf(text)).getByRole('button', { name: 'Leave it out' });
    await press(leave('Built thing 1.'), { detail: 1 });
    await press(leave('Built thing 2.'), { detail: 1 });
    await act(async () => { go(); });
    await settle();
    expect(api.calls).toEqual(['fact 1 {"updatedAt":7,"answer":"no"}']);
    vi.mocked(Date.now).mockRestore();
  });

  it('Approve is not held by an open fact, and its message says it was not used', async () => {
    const { api } = await open(viewOf(found(fact('1'), fact('2', { answer: 'no' }))));
    await press(button('Approve')!);
    await settle();
    expect(api.calls).toEqual(['approve']);
    expect(spoken.getHistory().map((m) => m.title)).toContain('Approved. 1 fact from your files not used.');
  });

  it('looking: says so with a Stop; what came is read by itself, and typed words, the editor and the focus stay', async () => {
    const { api } = await open(viewOf(undefined, { looking: true }));
    expect(screen.getByText('Looking in your context folders')).toBeTruthy();
    expect(screen.getByText('You can go on reviewing')).toBeTruthy();
    expect(button('Stop')).toBeTruthy();
    await press(within(document.querySelector<HTMLElement>('[data-card="a"]')!).getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Your words' });
    fireEvent.change(box, { target: { value: 'My own words' } });
    box.focus();
    api.now = viewOf(found(fact('1')));
    await screen.findByText('Built thing 1.', {}, { timeout: 4000 });
    expect((screen.getByRole('textbox', { name: 'Your words' }) as HTMLTextAreaElement).value).toBe('My own words');
    expect(document.activeElement).toBe(box);
  });

  it('a read sent while a save is out does not bring the old view back', async () => {
    const { api } = await open(viewOf(found(fact('1')), { asking: true }));
    const [write, answer] = gate();
    const [read, arrive] = gate();
    api.gate = write;
    const card = () => within(document.querySelector<HTMLElement>('[data-card="a"]')!);
    const name = card().getByRole('button', { name: /old|back/i }).textContent!;
    await press(card().getByRole('button', { name }));
    const reads = api.reads;
    api.hold = read;
    await vi.waitFor(() => expect(api.reads).toBeGreaterThan(reads), { timeout: 4000 });
    await act(async () => { answer(); });
    await settle();
    await act(async () => { arrive(); });
    await settle();
    expect(card().queryByRole('button', { name })).toBeNull();
  });

  it.each([
    ['stopped', 'Stopped looking in your files.', 'Look again'],
    ['failed', 'The resume was made without them.', 'Try again'],
    ['never looked', null, 'Look in my context folders'],
  ] as const)('%s: its button looks, and the focus stays in the box', async (state, said, name) => {
    const { api } = await open(viewOf(state === 'never looked' ? undefined : { state, items: [] }));
    if (said) expect(screen.getByText(said)).toBeTruthy();
    if (state === 'failed') expect(screen.getByText("Couldn't read your context folders")).toBeTruthy();
    api.next = viewOf(undefined, { looking: true });
    await press(button(name)!);
    await settle();
    expect(api.calls).toEqual(['look']);
    expect(document.activeElement).toBe(document.querySelector('[data-found]'));
  });

  it('Stop ends the look', async () => {
    const { api } = await open(viewOf(undefined, { looking: true }));
    api.next = viewOf({ state: 'stopped', items: [] });
    await press(button('Stop')!);
    await settle();
    expect(api.calls).toEqual(['stop']);
    expect(screen.getByText('Stopped looking in your files.')).toBeTruthy();
  });

  it('none found says only that', async () => {
    await open(viewOf({ state: 'none', items: [] }));
    expect(screen.getByText('Nothing new for this job in your context folders.')).toBeTruthy();
    expect(button(/Look/)).toBeNull();
  });

  it('folders not to be looked in and no facts: nothing at all', async () => {
    await open(viewOf({ state: 'failed', items: [] }, { folders: undefined }));
    expect(document.querySelector('[data-found]')).toBeNull();
  });

  it('on a phone the switch of the notes says how many facts wait', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((q) => ({ matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
    await open(viewOf(found(fact('1'))));
    expect(button('Side note and 1 fact')).toBeTruthy();
    vi.mocked(window.matchMedia).mockRestore();
  });
});
