import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import type { FigureAsk, JobResumePut, JobResumeView, ReviewDraft, WordingChange } from '@jh/shared';
import { shortDate } from '@/lib/format';
import { COMPACT } from '@/lib/use-compact';
import { renderWithClient, testQueryClient } from '../../test/fixtures';
import { server } from '../../test/setup';
import { spoken } from '../../test/toasts';
import { JobReview } from './JobReview';
import { GeneralReview } from './WordingReview';
import { useJobSource } from './job-source';
import { tickedOf } from './FigureQuestion';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const change = (id: string, old: string, text: string, o: Partial<WordingChange> = {}): WordingChange =>
  ({ id, lineId: `l-${id}`, job: null, kind: 'reworded', terms: [], plus: [], old, ai: text, text, reason: 'The post asks for it.', checked: null, status: 'new', ...o });
const DB = change('a', 'Ran Postgres in production.', 'Ran PostgreSQL in production.');
const MOVED = change('m', 'Led the on-call rota.', 'Led the on-call rota.', { kind: 'moved', after: null });
const OUT = change('o', 'Fixed the office printer.', '', { kind: 'out' });
const ASKED = change('f', 'Cut costs.', 'Cut costs 40%.', { ask: { words: ['40%'], ok: false, figure: { added: true } } as never });

const draftOf = (changes: WordingChange[], o: Partial<ReviewDraft> = {}): ReviewDraft => ({ terms: [], changes, missing: [], jobs: 1, removed: 0, ...o });
function viewOf(o: Partial<JobResumeView> = {}, changes: WordingChange[] = [DB, MOVED, OUT, ASKED], draft: Partial<ReviewDraft> = {}): JobResumeView {
  const printed = changes.filter((c) => c !== OUT);
  return {
    jobId: 1, company: 'Quietloom', title: 'Staff Engineer', state: 'draft', error: null, cannot: null, edited: false, approved: null, sent: null, same: null, undo: null,
    review: {
      state: 'ready', updatedAt: 7, hash: 'h1', contact: null, jobs: [], lists: [], draft: draftOf(changes, draft),
      doc: { v: 1, sections: [{ title: 'EXPERIENCE', blocks: printed.map((c) => ({ kind: 'bullet', text: c.text, runs: [], ids: [c.lineId!] })) }] },
      ids: Object.fromEntries(changes.map((c) => [c.id, c.lineId!])), gaps: [{ changeId: 'o', section: 0, index: 2 }],
    },
    ...o,
  };
}
const APPROVED = { at: '2026-12-12T10:00:00.000Z' } as NonNullable<JobResumeView['approved']>;

/** A stand-in for the server: one view per job; `act` answers name what a POST turns it into. */
function serve(...views: JobResumeView[]) {
  const api = {
    now: new Map(views.map((v) => [v.jobId, v])), calls: [] as string[], put: [] as JobResumePut[], general: null as string | null, gate: null as null | Promise<void>,
  };
  const answer = (id: unknown, o: Partial<JobResumeView>) => { const next = { ...api.now.get(Number(id))!, ...o }; api.now.set(Number(id), next); return HttpResponse.json(next); };
  server.use(
    http.get('*/api/resumes/general', () => HttpResponse.json({ state: 'ready', approvedAt: api.general })),
    http.get('*/api/resumes/jobs', () => HttpResponse.json([])),
    http.get('*/api/resumes/jobs/:id', ({ params }) => { const v = api.now.get(Number(params.id)); return v ? HttpResponse.json(v) : HttpResponse.json({ message: 'no' }, { status: 404 }); }),
    http.put('*/api/resumes/jobs/:id', async ({ params, request }) => {
      const body = (await request.json()) as JobResumePut;
      api.put.push(body);
      await api.gate;
      const v = api.now.get(Number(params.id))!;
      const d = v.review!.draft!;
      return answer(params.id, { edited: true, review: { ...v.review!, updatedAt: body.updatedAt + 1, draft: { ...d, changes: d.changes.map((c) => { const p = body.changes.find((x) => x.id === c.id); return p ? { ...c, text: p.text, status: p.status } : c; }) } } });
    }),
    http.post('*/api/resumes/jobs/:id/:act', async ({ params, request }) => {
      api.calls.push(`${params.act as string} ${params.id as string} ${await request.text()}`.trim());
      await api.gate;
      if (params.act === 'approve') return answer(params.id, { state: 'approved', review: null, undo: { was: 'approve', at: 11 } });
      if (params.act === 'keep') return answer(params.id, { state: 'approved', review: null, undo: { was: 'keep', at: 12 } });
      return answer(params.id, viewOf({ jobId: Number(params.id) }));
    }),
    http.get('*/api/resumes/jobs/:id/pdf', ({ request }) => { api.calls.push(`pdf ${new URL(request.url).search}`); return HttpResponse.json({ message: 'no pdf' }, { status: 409 }); }),
  );
  return api;
}

const props = () => ({ from: null as 'Resumes' | null, onClose: vi.fn(), onOpen: vi.fn(), onOpenJob: vi.fn(), onCareer: vi.fn() });
const open = async (view: JobResumeView = viewOf(), p: Partial<ReturnType<typeof props>> & { from?: 'Resumes' } = {}, ready: RegExp | string = 'Staff Engineer') => {
  const api = serve(view);
  const on = { ...props(), ...p };
  const r = renderWithClient(<JobReview jobId={view.jobId} {...on} />);
  await screen.findByText(ready);
  return { api, on, ...r };
};
const button = (name: string | RegExp) => screen.queryByRole('button', { name });
const press = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const said = () => spoken.getHistory().map((m) => m.title);
const card = (id: string) => within(document.querySelector<HTMLElement>(`[data-card="${id}"]`)!);
/** Presses the newest message's Undo. */
const undo = async (title: string) => { await act(async () => { spoken.getHistory().filter((m) => m.title === title).at(-1)!.action!.onClick(); }); await settle(); };
const typeInto = async (id: string, text: string) => {
  await press(card(id).getByRole('button', { name: 'Edit' }));
  fireEvent.change(card(id).getByRole('textbox', { name: 'Your words' }), { target: { value: text } });
};

describe('A job’s review window', () => {
  it('header: Back names the company, or Resumes; title, job title, Download of the draft; a draft with every new kind renders', async () => {
    const { api, unmount } = await open(viewOf({}, [DB, MOVED, OUT, change('g', 'Ran Go.', 'Ran Go.', {})]));
    expect(screen.getByRole('heading', { name: 'Resume for Quietloom' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Resume for Quietloom' })).toBeTruthy();
    expect(button('Back to Quietloom')).toBeTruthy();
    expect(card('m').getByRole('heading').textContent).toBe('Moved');
    expect(card('o').getByRole('heading').textContent).toBe('Left out');
    await press(button('Download')!);
    await press(screen.getByRole('menuitem', { name: 'Word (.docx)' }));
    await waitFor(() => expect(api.calls).toEqual(['pdf ?of=draft&as=word']));
    unmount();
    await open(viewOf(), { from: 'Resumes' });
    expect(button('Back to Resumes')).toBeTruthy();
  });

  it('a post that names no company: the window goes by the job’s title', async () => {
    await open(viewOf({ company: 'Client not named' }, [DB]), {}, 'Resume for Staff Engineer');
    expect(button('Back to the job')).toBeTruthy();
    expect(screen.queryByText(/Client not named/)).toBeNull();
  });

  it('a card’s button saves the whole state, with no answer and no yes', async () => {
    const { api } = await open(viewOf({}, [DB]));
    await press(card('a').getByRole('button', { name: 'Use the old words' }));
    await waitFor(() => expect(api.put).toEqual([{ updatedAt: 7, changes: [{ id: 'a', text: 'Ran PostgreSQL in production.', status: 'old', ok: false, checked: null }], answer: null, yes: null }]));
  });

  it('the box of terms has the job’s words; x sends only the term pressed, with what the window showed', async () => {
    const missing = [
      { term: 'Kafka', key: 'kafka', spellings: ['Kafka'], jobs: 1, home: null, answer: null },
      { term: 'Rust', key: 'rust', spellings: ['Rust'], jobs: 1, home: null, answer: { used: false as const } },
    ];
    const { api } = await open(viewOf({}, [DB], { missing }));
    const box = within(screen.getByRole('region', { name: 'Also in the post, not on your resume' }));
    expect(box.getByText('+ I have used it × I have not', { exact: false, normalizer: (s) => s.replace(/\s+/g, ' ').trim() })).toBeTruthy();
    expect(box.queryByText('1 job')).toBeNull();
    await press(box.getByRole('button', { name: 'I have not used Kafka' }));
    await waitFor(() => expect(api.put[0].answer).toEqual({ term: 'Kafka', was: null, now: { used: false } }));
    await press(box.getByRole('button', { name: 'Undo Rust' }));
    await waitFor(() => expect(api.put[1]?.answer).toEqual({ term: 'Rust', was: { used: false }, now: null }));
  });

  it.each([['uploaded', null], ['general', APPROVED.at]])('no change: it says so, in the words for the %s resume, and can be approved', async (mine, approvedAt) => {
    const api = serve(viewOf({}, []));
    api.general = approvedAt;
    renderWithClient(<JobReview jobId={1} {...props()} />);
    expect(await screen.findByRole('heading', { name: `No changes. Your ${mine} resume already fits this post.` })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Approve' }).getAttribute('aria-disabled')).toBeNull();
  });

  it('J16: words typed for one job show in no other job’s window and do not stop its Approve', async () => {
    const api = serve(viewOf({}, [DB]), viewOf({ jobId: 12, company: 'Acme' }, [DB]));
    // Refused, so the words are still the window's own when it goes.
    server.use(http.put('*/api/resumes/jobs/:id', () => HttpResponse.json({ message: 'no' }, { status: 500 })));
    const on = props();
    const qc = testQueryClient();
    const at = (jobId: number) => <QueryClientProvider client={qc}><JobReview key={jobId} jobId={jobId} {...on} /></QueryClientProvider>;
    const r = render(at(1));
    await screen.findByRole('article', { name: 'Draft resume' });
    await typeInto('a', 'Kept for job one.');
    r.rerender(at(12));
    await screen.findByRole('heading', { name: 'Resume for Acme' });
    await screen.findByRole('article', { name: 'Draft resume' });
    expect(card('a').queryByRole('textbox')).toBeNull();
    await press(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(api.calls.map((c) => c.split(' ')[0])).toEqual(['approve']));
    r.rerender(at(1));
    await screen.findByRole('heading', { name: 'Resume for Quietloom' });
    expect((card('a').getByRole('textbox') as HTMLTextAreaElement).value).toBe('Kept for job one.');
    // Gone here, not after the handlers are: leaving saves what it holds.
    r.unmount();
    await settle();
  });

  it('J16: words typed in the general window do not show in a job’s and do not stop its Approve', async () => {
    const api = serve(viewOf({}, [DB]));
    // Both drafts hold a change of one id; the refused save keeps the words the window's own.
    server.use(
      http.get('*/api/resumes/general/wording', () => HttpResponse.json({ ...viewOf({}, [DB]).review, error: null, under: null, needsMatches: false })),
      http.put('*/api/resumes/general/wording', () => HttpResponse.json({ message: 'no' }, { status: 500 })),
    );
    const qc = testQueryClient();
    const general = <QueryClientProvider client={qc}><GeneralReview onClose={vi.fn()} onApproved={vi.fn()} /></QueryClientProvider>;
    const r = render(general);
    await screen.findByRole('article', { name: 'Draft resume' });
    await typeInto('a', 'Kept for the general one.');
    r.rerender(<QueryClientProvider client={qc}><JobReview jobId={1} {...props()} /></QueryClientProvider>);
    await screen.findByRole('heading', { name: 'Resume for Quietloom' });
    await screen.findByRole('article', { name: 'Draft resume' });
    expect(card('a').queryByRole('textbox')).toBeNull();
    await press(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(api.calls.map((c) => c.split(' ')[0])).toEqual(['approve']));
    r.rerender(general);
    await screen.findByRole('article', { name: 'Draft resume' });
    expect((card('a').getByRole('textbox') as HTMLTextAreaElement).value).toBe('Kept for the general one.');
    r.unmount();
    await settle();
  });

  it('Approve: “Approved.” with an Undo that sends what the view named and opens the window again', async () => {
    const { api, on } = await open(viewOf({}, [DB]));
    await press(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(said()).toContain('Approved.'));
    expect(api.calls).toEqual(['approve 1 {"updatedAt":7,"hash":"h1"}']);
    expect(on.onClose).toHaveBeenCalled();
    expect(on.onOpen).not.toHaveBeenCalled();
    await undo('Approved.');
    expect(api.calls.at(-1)).toBe('undo 1 {"was":"approve","at":11}');
    expect(on.onOpen).toHaveBeenCalledWith(1);
  });

  it('the kept-copy box: Keep drops the newer edits, says what stays on the record, and Undo brings them back', async () => {
    const missing = [{ term: 'Kafka', key: 'kafka', spellings: ['Kafka'], jobs: 1, home: null, answer: { used: true as const, job: 'j1', note: '' }, wrote: { fact: 'f1' } }];
    const { api, on } = await open(viewOf({ approved: APPROVED, edited: true }, [DB], { missing, wrote: true }));
    let go!: () => void;
    api.gate = new Promise<void>((r) => { go = r; });
    expect(screen.getByText('Your approved version stays until you approve this.')).toBeTruthy();
    const keep = screen.getByRole('button', { name: 'Keep the approved version' });
    await press(keep);
    // A second press while it is out sends nothing.
    await settle();
    await press(keep);
    await act(async () => go());
    await waitFor(() => expect(said()).toContain('Your newer edits were dropped. What you added to your record stays.'));
    expect(on.onClose).toHaveBeenCalled();
    await undo('Your newer edits were dropped. What you added to your record stays.');
    expect(api.calls).toEqual(['keep 1', 'undo 1 {"was":"keep","at":12}']);
    expect(on.onOpen).toHaveBeenCalledWith(1);
  });

  it('Keep with nothing written to the record says only what was dropped; a refused Keep says why and stays', async () => {
    const { on } = await open(viewOf({ approved: APPROVED, edited: true }, [DB]));
    server.use(http.post('*/api/resumes/jobs/1/keep', () => HttpResponse.json({ message: 'It changed. Look again.' }, { status: 409 })));
    await press(screen.getByRole('button', { name: 'Keep the approved version' }));
    expect(await screen.findByText('It changed. Look again.')).toBeTruthy();
    expect(on.onClose).not.toHaveBeenCalled();
    server.use(http.post('*/api/resumes/jobs/1/keep', () => HttpResponse.json(viewOf({ state: 'approved', review: null }))));
    await press(screen.getByRole('button', { name: 'Keep the approved version' }));
    await waitFor(() => expect(said()).toContain('Your newer edits were dropped.'));
  });

  it('a save names a line with no change and carries the Yes', async () => {
    const api = serve(viewOf({ approved: APPROVED, edited: true }, [DB]));
    const qc = testQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const hook = renderHook(() => useJobSource(1), { wrapper });
    await waitFor(() => expect(hook.result.current.read.data).toBeTruthy());
    await act(async () => { await hook.result.current.source.put({ line: { lineId: 'l-9', text: 'Typed here.' }, yes: { id: 'a', also: [] } }); });
    expect(api.put[0].changes.at(-1)).toEqual({ lineId: 'l-9', text: 'Typed here.', status: 'new', ok: false, checked: null, typed: true });
    expect(api.put[0].yes).toEqual({ id: 'a', also: [] });
  });

  it('Back on a reopened draft with nothing changed keeps the approved version, saying nothing', async () => {
    const { api, on } = await open(viewOf({ approved: APPROVED }, [DB]));
    const before = said().length;
    await press(button('Back to Quietloom')!);
    await waitFor(() => expect(api.calls).toEqual(['keep 1']));
    expect(on.onClose).toHaveBeenCalled();
    expect(said()).toHaveLength(before);
  });

  it.each([
    ['the draft was edited', viewOf({ approved: APPROVED, edited: true }, [DB])],
    ['nothing was ever approved', viewOf({}, [DB])],
    ['the draft cannot be built', viewOf({ approved: APPROVED, review: null, cannot: { reason: 'Being read.', action: null } }, [DB])],
  ])('Back keeps nothing where %s', async (_, view) => {
    const { api, on } = await open(view);
    await press(button('Back to Quietloom')!);
    await settle();
    expect([api.calls, on.onClose.mock.calls.length]).toEqual([[], 1]);
  });

  it('Back keeps nothing while a change is still being saved', async () => {
    const { api } = await open(viewOf({ approved: APPROVED }, [DB]));
    let go!: () => void;
    api.gate = new Promise<void>((r) => { go = r; });
    await press(card('a').getByRole('button', { name: 'Use the old words' }));
    await press(button('Back to Quietloom')!);
    await act(async () => go());
    await settle();
    expect(api.calls).toEqual([]);
  });
  it('typed words are saved by Back, and the draft they made is not dropped', async () => {
    const { api, on } = await open(viewOf({ approved: APPROVED }, [DB]));
    await typeInto('a', 'My own words.');
    await press(button('Back to Quietloom')!);
    await waitFor(() => expect(on.onClose).toHaveBeenCalled());
    await settle();
    expect([api.put[0].changes[0].text, api.calls]).toEqual(['My own words.', []]);
  });

  it('the browser’s Back keeps too', async () => {
    window.history.replaceState(null, '', '/?review=1');
    const { api } = await open(viewOf({ approved: APPROVED }, [DB]));
    await act(async () => { window.history.replaceState(null, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); });
    await waitFor(() => expect(api.calls).toEqual(['keep 1']));
  });

  it('the browser’s Back with words typed and not saved yet keeps nothing', async () => {
    const { api, unmount } = await open(viewOf({ approved: APPROVED }, [DB]));
    await typeInto('a', 'Not saved yet.');
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    await settle();
    expect(api.calls).toEqual([]);
    // Gone here, not after the handlers are: leaving saves what it holds.
    unmount();
    await settle();
  });

  it('a step through history that does not leave the window keeps nothing: its own address, or a sheet closing on a phone', async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    const sheet = document.body.appendChild(Object.assign(document.createElement('div'), { role: 'dialog' }));
    try {
      window.history.replaceState(null, '', '/?review=1');
      const { api } = await open(viewOf({ approved: APPROVED }, [DB]));
      await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
      sheet.dataset.state = 'open';
      await act(async () => { window.history.replaceState(null, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); });
      await settle();
      expect(api.calls).toEqual([]);
    } finally {
      sheet.remove();
      window.matchMedia = real;
    }
  });

  it('a copy read earlier that says approved does not close the window on a draft', async () => {
    serve(viewOf({}, [DB]));
    const on = props();
    const qc = testQueryClient();
    qc.setQueryData(['resumes', 'jobs', 1], viewOf({ state: 'approved', review: null }));
    const r = render(<QueryClientProvider client={qc}><JobReview jobId={1} {...on} /></QueryClientProvider>);
    await screen.findByRole('article', { name: 'Draft resume' });
    expect(on.onClose).not.toHaveBeenCalled();
    r.unmount();
    await settle();
  });

  it('Back keeps nothing while a note typed in a + form is not sent', async () => {
    const missing = [{ term: 'Kafka', key: 'kafka', spellings: ['Kafka'], jobs: 1, home: null, answer: null }];
    const v = viewOf({ approved: APPROVED }, [DB], { missing });
    v.review!.jobs = [{ id: 'j1', title: 'Engineer', employer: 'Acme' }];
    const { api, unmount } = await open(v);
    await press(screen.getByRole('button', { name: 'I have used Kafka' }));
    fireEvent.change(screen.getByRole('textbox', { name: /What did you do with it/ }), { target: { value: 'Ran it.' } });
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    await settle();
    expect(api.calls).toEqual([]);
    unmount();
    await settle();
  });

  it('the same-employer box names the other job and opens it', async () => {
    const { on } = await open(viewOf({ same: { jobId: 5, title: 'Editor', at: '2026-12-12T12:00:00.000Z', more: 2 } }, [DB]));
    expect(screen.getByText(`You already applied to Quietloom on ${shortDate('2026-12-12T12:00:00.000Z')}`)).toBeTruthy();
    expect(screen.getByText('For Editor, and 2 more there. Check that both resumes agree.')).toBeTruthy();
    await press(screen.getByRole('button', { name: 'Open that job' }));
    expect(on.onOpenJob).toHaveBeenCalledWith(5);
  });

  it('cannot: the reason and its button to My career', async () => {
    const { on } = await open(viewOf({ review: null, cannot: { reason: 'My career has not read your resume.', action: 'career' } }), {}, 'My career has not read your resume.');
    await press(screen.getByRole('button', { name: 'Open My career' }));
    expect(on.onCareer).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Approve' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('a job with no draft closes the window; so does a 404', async () => {
    serve(viewOf({ state: 'approved', review: null, approved: APPROVED }));
    const none = props();
    const r = renderWithClient(<JobReview jobId={1} {...none} />);
    await waitFor(() => expect(none.onClose).toHaveBeenCalled());
    r.unmount();
    const off = props();
    renderWithClient(<JobReview jobId={2} {...off} />);
    await waitFor(() => expect(off.onClose).toHaveBeenCalled());
  });
  it('a read that fails says so and offers to try again', async () => {
    serve(viewOf({}, [DB]));
    server.use(http.get('*/api/resumes/jobs/1', () => HttpResponse.json({}, { status: 500 })));
    const on = props();
    renderWithClient(<JobReview jobId={1} {...on} />);
    expect(await screen.findByText('Could not load this resume.')).toBeTruthy();
    expect(on.onClose).not.toHaveBeenCalled();
  });
});

// Backlog 248, the second half: what a job's draft shows and takes in the text and on its cards.
const bullet = (id: string, text: string) => ({ kind: 'bullet' as const, text, runs: [], ids: [id] });
const JOB_HEAD = { kind: 'job' as const, id: 'j1', head: { title: 'Engineer', employer: 'Acme', place: '', dates: '2020' }, lines: ['Engineer', 'Acme • 2020'] };
/** A draft over a small resume: a job head, `lines` under it, the job's skills line. */
function textView(changes: WordingChange[], lines: [string, string][], o: { gaps?: { changeId: string; section: number; index: number }[]; draft?: Partial<ReviewDraft> } = {}) {
  const v = viewOf({}, changes, o.draft);
  v.review = {
    ...v.review!, gaps: o.gaps ?? [], ids: Object.fromEntries(changes.map((c) => [c.id, c.lineId ?? c.id])),
    doc: { v: 1, sections: [{ title: 'EXPERIENCE', blocks: [JOB_HEAD, ...lines.map(([id, text]) => bullet(id, text)), { kind: 'plain', text: 'Tools: Git', runs: [], ids: [] }] }] },
  };
  return v;
}
const paper = () => within(screen.getByRole('article', { name: 'Draft resume' }));
const lineButton = (text: string) => paper().getByRole('button', { name: `Edit: ${text}` });
const editor = () => screen.getByRole('textbox', { name: 'Your words' }) as HTMLTextAreaElement;
const words = (value: string) => fireEvent.change(editor(), { target: { value } });
const buttons = (id: string) => card(id).getAllByRole('button').map((b) => b.textContent || b.getAttribute('aria-label'));
const sent = (api: { put: JobResumePut[] }, id: string) => api.put.at(-1)!.changes.find((c) => c.id === id);

describe('A job’s cards', () => {
  const NOTE = change('n', '', 'Ran the Kafka cluster.', { lineId: null, job: 'j1', kind: 'added', ai: 'Ran the Kafka cluster.' });
  const MINE = change('p', 'Wrote docs.', 'Wrote the docs.', { ai: 'Wrote docs.' });
  const LIST = change('t', 'Tools: Git', 'Tools: Git', { kind: 'added', terms: ['Rust'], plus: ['Rust'] });
  const KEPT = { ...DB, id: 'k', lineId: 'l-k', status: 'old' as const };
  const TAKEN = { ...NOTE, id: 'x', status: 'old' as const };

  it('a moved line that also has new words shows what it was, and one button undoes both', async () => {
    const both = { ...MOVED, ai: `${MOVED.old}, Rust`, text: `${MOVED.old}, Rust`, terms: ['Rust'] };
    await open(viewOf({}, [both]));
    expect(card('m').getByRole('heading').textContent).toBe('Moved');
    expect(card('m').getByText('Was').nextElementSibling!.textContent).toBe(MOVED.old);
    expect(buttons('m')).toContain('Undo the move and words');
  });

  it('each kind names its way back; a moved line has no “Was”, a left-out one shows the line and no Edit', async () => {
    await open(viewOf({}, [DB, MOVED, OUT, NOTE, MINE, LIST, KEPT, TAKEN]));
    const back = Object.fromEntries(['a', 'm', 'o', 'n', 'p', 't', 'k', 'x'].map((id) => [id, buttons(id).filter((b) => b !== 'Edit' && !b!.startsWith('Checked')).join()]));
    expect(back).toEqual({ a: 'Use the old words', m: 'Move it back', o: 'Put it back', n: 'Take it out', p: 'Use the old words', t: 'Use the old words', k: 'Use the new version', x: 'Use the new version' });
    expect(card('m').queryByText('Was')).toBeNull();
    expect(card('o').getByText('The line').nextElementSibling!.textContent).toBe('Fixed the office printer.');
    expect(card('o').queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(card('a').getByText('Was')).toBeTruthy();
  });

  it('a line only the person changed, put back to the old words, gets their words again', async () => {
    const { api } = await open(viewOf({}, [{ ...MINE, status: 'old' }]));
    await press(card('p').getByRole('button', { name: 'Use the new version' }));
    await waitFor(() => expect(sent(api, 'p')).toMatchObject({ text: 'Wrote the docs.', status: 'new' }));
  });

  it('an answered change that reads as its line always did has no card and no mark: the line is a plain one', async () => {
    const SAME = change('s', 'Ran 8 servers.', 'Ran 8 servers.');
    await open(textView([SAME], [['l-s', 'Ran 8 servers.']]));
    expect(document.querySelector('[data-card="s"]')).toBeNull();
    expect(screen.getByRole('heading', { name: 'No changes. Your uploaded resume already fits this post.' })).toBeTruthy();
    expect(screen.getByRole('article').querySelector('mark')).toBeNull();
    expect(lineButton('Ran 8 servers.')).toBeTruthy();
  });
});

describe('Left-out places in the text', () => {
  const two = { ...OUT, id: 'o2', lineId: 'l-o2', old: 'Watered the plants.' };
  const last = { ...OUT, id: 'o3', lineId: 'l-o3', old: 'Sorted the mail.' };
  const end = { ...OUT, id: 'o4', lineId: 'l-o4', old: 'Fed the fish.' };
  const view = () => textView([OUT, two, last, end], [['l1', 'First.'], ['l2', 'Second.']], { gaps: [{ changeId: 'o', section: 0, index: 2 }, { changeId: 'o2', section: 0, index: 2 }, { changeId: 'o4', section: 0, index: 4 }, { changeId: 'o3', section: 1, index: 0 }] });

  it('each has its own button where it stood, the last after every section, with its check mark', async () => {
    const { api } = await open(view());
    const order = [...screen.getByRole('article').querySelectorAll('[data-change], h3, [data-line] , p')].flatMap((e) => (e.getAttribute('data-change') ?? (e.textContent === 'First.' || e.textContent === 'Second.' ? e.textContent : [])));
    expect([...new Set(order)]).toEqual(['First.', 'o', 'o2', 'Second.', 'o4', 'o3']);
    expect(paper().getAllByRole('button', { name: '1 line left out' })).toHaveLength(4);
    await press(paper().getByRole('button', { name: 'Checked: Sorted the mail.' }));
    await waitFor(() => expect(sent(api, 'o3')!.checked).toBe(''));
  });

  it('a press shows the line’s card: beside it, and in a sheet on a phone', async () => {
    const r = await open(view());
    await press(paper().getAllByRole('button', { name: '1 line left out' })[0]);
    expect(await screen.findByRole('group', { name: 'About this line' })).toBeTruthy();
    r.unmount();
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    try {
      await open(view());
      await press(screen.getByRole('button', { name: 'Resume' }));
      await press(paper().getAllByRole('button', { name: '1 line left out' })[1]);
      expect(within(await screen.findByRole('dialog', { name: 'About this line' })).getByText('Watered the plants.')).toBeTruthy();
    } finally { window.matchMedia = real; }
  });
});

describe('A line edited where it stands', () => {
  const view = () => textView([DB], [['l-a', DB.text], ['l2', 'Second.']]);

  it('Enter, Space and a press open it; Cancel and an untouched Escape leave it, and the focus goes back to the line', async () => {
    const { api } = await open(view());
    for (const act_ of [() => fireEvent.keyDown(lineButton('Second.'), { key: 'Enter' }), () => fireEvent.keyDown(lineButton('Second.'), { key: ' ' }), () => fireEvent.click(lineButton('Second.'))]) {
      await act(async () => { act_(); });
      expect(document.activeElement).toBe(editor());
      await press(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(document.activeElement).toBe(lineButton('Second.')));
    }
    await press(lineButton('Second.'));
    words('Typed.');
    fireEvent.keyDown(editor(), { key: 'Escape' });
    expect(editor().value).toBe('Typed.');
    words('Second.');
    await act(async () => { fireEvent.keyDown(editor(), { key: 'Escape' }); });
    expect(screen.queryByRole('textbox', { name: 'Your words' })).toBeNull();
    expect(api.put).toEqual([]);
  });

  it('Ctrl+Enter saves it as a line with no change, and the focus goes to the line as it now prints', async () => {
    const api = serve(view());
    server.use(http.put('*/api/resumes/jobs/1', async ({ request }) => {
      const body = (await request.json()) as JobResumePut;
      api.put.push(body);
      const made = change('z', 'Second.', body.changes.at(-1)!.text, { lineId: 'l2', ai: 'Second.' });
      return HttpResponse.json(textView([DB, made], [['l-a', DB.text], ['l2', made.text]]));
    }));
    renderWithClient(<JobReview jobId={1} {...props()} />);
    await screen.findByText('Staff Engineer');
    await press(await screen.findByRole('button', { name: 'Edit: Second.' }));
    words('Second, better.');
    await act(async () => { fireEvent.keyDown(editor(), { key: 'Enter', ctrlKey: true }); });
    await waitFor(() => expect(api.put[0].changes.at(-1)).toEqual({ lineId: 'l2', text: 'Second, better.', status: 'new', ok: false, checked: null, typed: true }));
    await waitFor(() => expect(document.activeElement).toBe(paper().getByText('better.', { exact: false }).closest('[data-line="l2"]')));
  });

  it('emptied, it is left out; a line whose change keeps the old words is saved to that change', async () => {
    const { api } = await open(textView([{ ...DB, status: 'old' }], [['l-a', DB.old], ['l2', 'Second.']]));
    await press(lineButton('Second.'));
    words('');
    await press(screen.getByRole('button', { name: 'Save line' }));
    await waitFor(() => expect(api.put.at(-1)!.changes.at(-1)).toMatchObject({ lineId: 'l2', text: '' }));
    await press(lineButton(DB.old));
    words('Ran Postgres at scale.');
    await press(screen.getByRole('button', { name: 'Save line' }));
    await waitFor(() => expect(sent(api, 'a')).toMatchObject({ text: 'Ran Postgres at scale.', status: 'new', typed: true }));
    expect(api.put.at(-1)!.changes.some((c) => 'lineId' in c)).toBe(false);
  });

  it('words typed in the text stop Approve and are saved by Back; a line gone meanwhile keeps them', async () => {
    const { api, on } = await open(view());
    await press(lineButton('Second.'));
    words('Not sent.');
    await press(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.getByRole('alert').textContent).toBe('Save or cancel your edit first.');
    expect([api.calls, document.activeElement]).toEqual([[], editor()]);
    await press(button('Back to Quietloom')!);
    await waitFor(() => expect(on.onClose).toHaveBeenCalled());
    expect(api.put.at(-1)!.changes.at(-1)).toMatchObject({ lineId: 'l2', text: 'Not sent.' });
  });

  it('typed words whose line went are shown to be discarded, not saved', async () => {
    const { api } = await open(view());
    await press(lineButton('Second.'));
    words('Kept words.');
    api.now.set(1, textView([DB], [['l-a', DB.text]]));
    await press(card('a').getByRole('button', { name: 'Use the old words' }));
    expect(await screen.findByText('This line is gone. Your text:')).toBeTruthy();
    // Opening another editor saves the rest: not this one.
    const puts = api.put.length;
    await press(card('a').getByRole('button', { name: 'Edit' }));
    await settle();
    expect(api.put).toHaveLength(puts);
    expect(screen.getByText('Kept words.')).toBeTruthy();
  });

  it('on a phone a refused save in the text is said there, and Approve leads back to it', async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    try {
      await open(view());
      server.use(http.put('*/api/resumes/jobs/1', () => HttpResponse.json({ message: 'Down.' }, { status: 500 })));
      const seg = (name: string) => screen.getByRole('button', { name });
      await press(seg('Resume'));
      await press(lineButton('Second.'));
      words('Refused.');
      await press(seg('Side note'));
      await waitFor(() => expect(seg('Resume').getAttribute('aria-pressed')).toBe('true'));
      expect(screen.getByRole('alert').textContent).toBe('Not saved: Down.');
      await press(seg('Side note'));
      await press(screen.getByRole('button', { name: 'Approve' }));
      expect(seg('Resume').getAttribute('aria-pressed')).toBe('true');
      await waitFor(() => expect(document.activeElement).toBe(editor()));
    } finally { window.matchMedia = real; }
  });

  it('a save that ends after the focus moved on leaves it where it is', async () => {
    const { api } = await open(view());
    let go!: () => void;
    api.gate = new Promise<void>((r) => { go = r; });
    await press(lineButton('Second.'));
    words('Slow.');
    await press(screen.getByRole('button', { name: 'Save line' }));
    button('Download')!.focus();
    await act(async () => go());
    await settle();
    expect(document.activeElement).toBe(button('Download'));
  });

  it('a head says where it is changed, with a button there; a job’s skills line takes no press', async () => {
    const { on } = await open(view());
    expect(screen.queryByText('Change it in My career.')).toBeNull();
    await act(async () => { fireEvent.keyDown(paper().getByRole('button', { name: /Acme/ }), { key: 'Enter' }); });
    expect(screen.getByText('Change it in My career.')).toBeTruthy();
    await press(screen.getByRole('button', { name: 'Open My career' }));
    expect(on.onCareer).toHaveBeenCalled();
    expect(paper().getByText('Tools: Git').closest('[role="button"]')).toBeNull();
  });
});

describe('The question about a new figure', () => {
  const figure = (o: Partial<Extract<FigureAsk, { fact: string }>> = {}): FigureAsk => ({ fact: 'Ran 5 servers.', now: 'Ran 8 servers.', edit: false, also: [], ...o });
  const asked = (fig: FigureAsk, wordsAsked = ['8'], o: Partial<WordingChange> = {}) =>
    change('f', 'Ran 5 servers.', 'Ran 8 servers.', { ai: 'Ran 5 servers.', ask: { words: wordsAsked, ok: false, figure: fig } as never, before: { text: 'Ran 5 servers.', status: 'new' }, ...o });
  const view = (c: WordingChange) => textView([c], [['l-f', c.text], ['s1', 'I look after 5 servers.'], ['s2', 'Fed 5 cats.']]);
  const GENERAL = 'This also changes your general resume.';

  it('stands on the card and under the line, and Yes sends the lines ticked: one said the same way is ticked already', async () => {
    const also = [
      { lineId: 's1', text: 'I look after 5 servers.', now: 'I look after 8 servers.', same: true },
      { lineId: 's2', text: 'Fed 5 cats.', now: 'Fed 8 cats.', same: false },
      { lineId: 's3', text: '5 of them.', now: null, same: false },
    ];
    const { api } = await open(view(asked(figure({ also }))));
    expect(screen.getAllByText('8 is new on this line. Is it true?')).toHaveLength(2);
    expect(card('f').getByText(GENERAL)).toBeTruthy();
    expect(card('f').getByText('Change it in My career')).toBeTruthy();
    const boxes = () => card('f').getAllByRole('checkbox', { name: 'Change it there too' }) as HTMLInputElement[];
    expect(card('f').getByText('It also stands in these lines:')).toBeTruthy();
    expect(boxes().map((b) => b.checked)).toEqual([true, false]);
    expect(card('f').queryByRole('button', { name: 'It\'s right' })).toBeNull();
    fireEvent.click(boxes()[1]);
    const before = said().length;
    await press(card('f').getByRole('button', { name: 'Yes, add it to my record' }));
    await waitFor(() => expect(api.put[0].yes).toEqual({ id: 'f', also: ['s1', 's2'] }));
    await waitFor(() => expect(said().slice(before)).toContain('Added to your record.'));
  });

  it('a swap on a record line changes the general resume, a figure only added beside one does not', async () => {
    const r = await open(view(asked(figure())));
    expect(card('f').getByText(GENERAL)).toBeTruthy();
    r.unmount();
    await open(view(asked({ added: true })));
    expect(screen.queryByText(GENERAL)).toBeNull();
    // A tick kept for a line the server now offers no swap for sends nothing.
    expect(tickedOf(figure({ also: [{ lineId: 's3', text: '5 of them.', now: null, same: false }] }), { ticks: { s3: true } })).toEqual([]);
  });

  it.each([
    ['its record line is printed', figure({ fact: 'Fed 5 cats.' }), true],
    ['a ticked line is printed', figure({ fact: 'Unprinted.', also: [{ lineId: 's1', text: 'x', now: 'y', same: true }] }), true],
    ['only a line off the general resume is written', figure({ fact: 'Unprinted.' }), false],
  ])('an added line’s figure: the general resume changes where %s', async (_, fig, general) => {
    const note = asked(fig, ['8'], { lineId: null, job: 'j1', old: '', ai: 'Ran it.' });
    await open(textView([note], [['f', note.text], ['s1', 'x'], ['s2', 'Fed 5 cats.']]));
    expect(card('f').queryByText(GENERAL) !== null).toBe(general);
  });

  it('several words are named together, and a line the general resume never had says nothing of it', async () => {
    const note = asked({ added: true }, ['40%', 'Kafka'], { lineId: null, job: 'j1', old: '', ai: 'Ran it.', text: 'Ran Kafka 40%.' });
    await open(textView([note], [['f', note.text]]));
    expect(card('f').getByText('40% and Kafka are new on this line. Are they true?')).toBeTruthy();
    expect(card('f').getByRole('button', { name: 'Yes, add them to my record' })).toBeTruthy();
    expect(screen.queryByText(GENERAL)).toBeNull();
  });

  it('a figure not swapped one for one shows the record’s line to correct, sends what was typed, and says why it was refused', async () => {
    const { api } = await open(view(asked(figure({ edit: true, now: 'Ran 5 servers.' }))));
    server.use(http.put('*/api/resumes/jobs/1', async ({ request }) => {
      api.put.push((await request.json()) as JobResumePut);
      return HttpResponse.json({ message: 'The line in your record must hold the new figures.' }, { status: 400 });
    }));
    const box = () => card('f').getByRole('textbox', { name: /needs the new figure/ }) as HTMLTextAreaElement;
    const yes = () => card('f').getByRole('button', { name: 'Yes, add it to my record' });
    expect(box().value).toBe('Ran 5 servers.');
    fireEvent.change(box(), { target: { value: ' ' } });
    expect(yes().getAttribute('aria-disabled')).toBe('true');
    fireEvent.change(box(), { target: { value: 'Ran about 9 servers.' } });
    await press(yes());
    await waitFor(() => expect(api.put[0].yes).toEqual({ id: 'f', also: [], record: 'Ran about 9 servers.' }));
    expect(await card('f').findByText('Not saved: The line in your record must hold the new figures.')).toBeTruthy();
    expect(box().value).toBe('Ran about 9 servers.');
  });

  it('Put the old line back sends what stood before the edit', async () => {
    const { api } = await open(view(asked(figure(), ['8'], { before: { text: 'Ran five servers.', status: 'old' } })));
    await press(card('f').getByRole('button', { name: 'Put the old line back' }));
    await waitFor(() => expect(sent(api, 'f')).toMatchObject({ text: 'Ran five servers.', status: 'old' }));
  });

  it('an asked word reads as the line writes it; an unchanged figure comes with the word now after it', async () => {
    const c = change('w', 'Cut 23% of costs.', 'Cut 23% infrastructure costs for Kafka.', { ask: { words: ['23%', 'KAFKA'], ok: false } });
    await open(viewOf({}, [c]));
    expect(card('w').getByText('Check “23% infrastructure”, Kafka: is it right here?')).toBeTruthy();
  });

  it('any other new word keeps “is it right here?”', async () => {
    await open(view(change('f', 'Ran 5 servers.', 'Ran 5 Kafka servers.', { ask: { words: ['Kafka'], ok: false } })));
    expect(card('f').getByText('Check Kafka: is it right here?')).toBeTruthy();
    expect(card('f').getByRole('button', { name: 'It\'s right' })).toBeTruthy();
    expect(screen.queryByText(/new on this line/)).toBeNull();
  });
});

describe('A + with options', () => {
  it('asks which one, sends it, and the focus follows the card to its new name', async () => {
    const item = { term: 'A cloud', key: 'a cloud', spellings: ['A cloud', 'AWS', 'GCP'], jobs: 1, home: null, answer: null, choices: ['AWS', 'GCP'] };
    const v = viewOf({}, [DB], { missing: [item] });
    v.review!.jobs = [{ id: 'j1', title: 'Engineer', employer: 'Acme' }];
    const { api } = await open(v);
    server.use(http.put('*/api/resumes/jobs/1', async ({ request }) => {
      api.put.push((await request.json()) as JobResumePut);
      api.now.set(1, { ...v, review: { ...v.review!, updatedAt: 8, draft: { ...v.review!.draft!, missing: [{ ...item, term: 'AWS', answer: { used: true, job: 'j1', note: 'Ran it.' } }] } } });
      return HttpResponse.json(api.now.get(1)!);
    }));
    await press(screen.getByRole('button', { name: 'I have used A cloud' }));
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Which one?' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Which one?' }), { target: { value: 'AWS' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Where did you use it?' }), { target: { value: 'j1' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'What did you do with it?' }), { target: { value: 'Ran it.' } });
    const before = said().length;
    await press(screen.getByRole('button', { name: 'Add to my record' }));
    await waitFor(() => expect(api.put[0].answer).toEqual({ term: 'A cloud', was: null, now: { used: true, job: 'j1', note: 'Ran it.', skill: 'AWS' } }));
    await waitFor(() => expect(said().slice(before)).toContain('AWS added under Acme.'));
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-title="t:AWS"]')));
    expect(screen.queryByRole('form')).toBeNull();
  });
});
