import { Profiler } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { EMPTY_TRACE, type ApplyRunDetail, type ChatMessage, type ChatSource, type Question, type ToolCall } from '@jh/shared';
import { server } from '../../test/setup';
import { company, detail, testQueryClient } from '../../test/fixtures';
import { MessageBar } from '@/features/shell/MessageBar';
import { useJobs } from '@/api/hooks';
import { SideChat } from './SideChat';
import { setChatMeta } from './chatMeta';

/** The app's board keeps the jobs query mounted, so sendChat's last step (refetching jobs) takes a network round trip after the chat rows land. */
const JobsObserver = () => { useJobs(); return null; };

const AT = '2026-11-30T10:00:00.000Z';
const CO = '-Acme $|[*] Co';
const msg = (id: number, role: ChatMessage['role'], text: string, o: Partial<ChatMessage> = {}): ChatMessage => ({ id, role, text, outcome: role === 'assistant' ? 'done' : null, error: null, at: `2026-11-30T10:00:0${id}.000Z`, trace: EMPTY_TRACE, ...o });
const essay: Question = { fieldId: 'f2', label: 'Why do you want to work here?', kind: 'essay', options: [], required: true, reason: 'essay', context: null, draft: null, rememberable: true, placeholder: null, lookups: 0, folders: [] };
const text: Question = { ...essay, fieldId: 'f1', label: 'Salary?', kind: 'text' };

const callOf = (o: Partial<ToolCall> = {}): ToolCall => ({ id: 'c1', source: 'reports', sourceName: 'Reports', tool: 'read', arg: 'atlas/x.md', status: 'running', ms: null, ...o });
const nd = (...es: object[]) => es.map((e) => `${JSON.stringify(e)}\n`);
const saved = (calls: ToolCall[], down: { key: string; name: string }[] = []) => ({ trace: { v: 1 as const, calls, down } });

type Hit = { method: string; path: string; body: unknown };
/** `reply`: the POST's chunks (20 ms apart); a thrown 'drop' cuts the body after them. The GET answers after 30 ms. */
function serve(o: { rows?: ChatMessage[]; busy?: boolean; sources?: ChatSource[]; job?: Parameters<typeof detail>[1]; resume?: string | null; run?: Partial<ApplyRunDetail> | null; chatStatus?: number; post?: () => Response | Promise<Response> } = {}) {
  const hits: Hit[] = [];
  const st = { rows: o.rows ?? [], busy: o.busy ?? false };
  const reply = (chunks: string[], end: 'done' | 'drop', saved: Partial<ChatMessage> = {}, type = 'text/plain') => async () => {
    const stream = new ReadableStream({
      async start(c) {
        const enc = new TextEncoder();
        for (const ch of chunks) { await new Promise((r) => setTimeout(r, 20)); c.enqueue(enc.encode(ch)); }
        await new Promise((r) => setTimeout(r, 20));
        if (end === 'drop') { c.error(new Error('cut')); return; }
        st.rows.push(msg(st.rows.length + 1, 'assistant', chunks.join(''), saved));
        st.busy = false;
        c.close();
      },
    });
    return new HttpResponse(stream, { headers: { 'content-type': type } });
  };
  server.use(
    http.get('*/api/jobs/:id/chat', async () => {
      await new Promise((r) => setTimeout(r, 30));
      return o.chatStatus ? HttpResponse.json({ message: 'gone' }, { status: o.chatStatus }) : HttpResponse.json({ messages: st.rows, busy: st.busy, sources: o.sources ?? [{ key: 'reports', name: 'Reports', scope: [] }] });
    }),
    http.delete('*/api/jobs/:id/chat', ({ request }) => { hits.push({ method: 'DELETE', path: new URL(request.url).pathname, body: null }); st.rows = []; return new HttpResponse(null, { status: 204 }); }),
    http.get('*/api/jobs/:id', () => HttpResponse.json(detail(101, { company: CO, title: 'Senior Engineer', ...(o.run !== null && { applying: { runId: 9, state: o.run?.state ?? 'waiting' } }), ...o.job }))),
    http.get('*/api/profile', () => HttpResponse.json({ resumeFile: o.resume === undefined ? 'cv.pdf' : o.resume })),
    http.get('*/api/apply/runs/:id', () => HttpResponse.json({ id: 9, jobId: 101, state: 'waiting', questions: [text, essay], ...o.run })),
    http.get('*/api/apply', () => HttpResponse.json({ now: o.run === null ? null : { id: 9, jobId: 101, state: 'waiting' }, queue: [], finished: [], paused: false, needsYou: 0, enabled: true })),
    http.get('*/api/jobs', async () => { await new Promise((r) => setTimeout(r, 30)); return HttpResponse.json({ jobs: [], rejected: [], line: null, noProfile: false }); }),
    http.post('*/api/jobs/:id/chat/stop', ({ request }) => { hits.push({ method: 'POST', path: new URL(request.url).pathname, body: null }); return new HttpResponse(null, { status: 204 }); }),
    http.post('*/api/jobs/:id/chat', async ({ request }) => {
      const body = await request.json() as { text?: string; retry?: true };
      hits.push({ method: 'POST', path: new URL(request.url).pathname, body });
      if (body.retry && st.rows.at(-1)?.outcome === 'error') st.rows.pop(); // the server deletes the error row it retries
      if (body.text) st.rows.push(msg(st.rows.length + 1, 'user', body.text)); // the server saves the question at once
      return o.post ? o.post() : reply(['Hello ', 'world'], 'done')();
    }),
  );
  return { hits, st, reply };
}

/** Reply copies in the DOM at each commit (a Profiler fires in the commit, after layout, so `act` batching cannot hide one). */
function mount(jobId = 101, onClose: () => void = () => undefined) {
  const counts: Record<string, number[]> = {};
  const probes: string[] = [];
  const onRender = () => { for (const p of probes) (counts[p] ??= []).push(document.body.textContent!.split(p).length - 1); };
  const qc = testQueryClient(false);
  const view = render(
    <QueryClientProvider client={qc}><MessageBar /><JobsObserver /><Profiler id="p" onRender={onRender}><SideChat jobId={jobId} hidden={false} onAddSource={() => undefined} onManageSources={() => undefined} onClose={onClose} /></Profiler></QueryClientProvider>,
  );
  return { ...view, qc, counts, probe: (p: string) => { probes.push(p); } };
}
const box = () => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
/** The newest answer's copy button (a user message has one too). */
const copies = () => [...document.querySelectorAll<HTMLButtonElement>('[data-side="assistant"] button[aria-label="Copy message"]')];
const lastCopy = () => { const c = copies(); if (!c.length) throw new Error('no answer copy button'); return c.at(-1)!; };
const findCopy = () => waitFor(lastCopy);
const typeIn = (v: string) => fireEvent.change(box(), { target: { value: v } });

describe('SideChat', () => {
  it('shows the empty state, the context line and the suggestions, the first naming the company', async () => {
    serve();
    mount();
    expect(await screen.findByText('Ask anything about this job')).toBeTruthy();
    expect(screen.getByText('The AI reads the post, the company research, the score, your resume and your reports, and can search the web. Paste a question from the application to get a draft.')).toBeTruthy();
    expect(await screen.findByText(`💬 Context from · ${CO} · Senior Engineer`)).toBeTruthy();
    const names = (await screen.findAllByRole('button')).map((b) => b.textContent).filter((t) => /\?$|bullets$/.test(t ?? '') && !t!.startsWith('Ask about'));
    expect(names).toEqual([`Why do you want to work at ${CO}?`, 'What should I know before the interview?', 'Is the pay worth it for this role?', 'Summarise the research in 5 bullets']);
    expect(box().placeholder).toBe('Ask about this job, or paste a question from the application');
    expect(screen.getByText('Enter to send · Shift+Enter new line')).toBeTruthy();
  });

  it('shows skeleton bubbles while loading', () => {
    serve();
    const { container } = mount();
    expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(3);
  });

  it('a suggestion sends at once', async () => {
    const { hits } = serve();
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Summarise the research in 5 bullets' }));
    await waitFor(() => expect(hits).toEqual([{ method: 'POST', path: '/api/jobs/101/chat', body: { text: 'Summarise the research in 5 bullets' } }]));
  });

  // The chunk flow runs outside act: act batches the chunks into one commit and hides the doubles and gaps the probe counts.
  describe('I15 streaming', () => {
    beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false; });
    afterEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
    it('I15 normal end: streams into the live bubble, then exactly one saved copy on every commit', async () => {
      serve();
      const { counts, probe } = mount();
      probe('Hello world');
      probe('Hello');
      await screen.findByText('Ask anything about this job');
      typeIn('Tell me more');
      fireEvent.keyDown(box(), { key: 'Enter' });
      expect(await screen.findByText('Tell me more')).toBeTruthy(); // pending question
      await waitFor(() => expect(screen.getByText('Hello')).toBeTruthy()); // partial text
      await waitFor(() => expect(screen.getByText('Hello world')).toBeTruthy());
      await waitFor(() => expect(lastCopy()).toBeTruthy());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy());
      await new Promise((r) => setTimeout(r, 100)); // a late second copy would show here
      expect(Math.max(...counts['Hello world']!)).toBe(1);
      expect(counts['Hello world']!.at(-1)).toBe(1);
      expect(screen.getAllByText('Tell me more')).toHaveLength(1);
      // no gap: once the reply shows, no later commit is without it
      const from = counts['Hello']!.findIndex((n) => n > 0);
      expect(from).toBeGreaterThanOrEqual(0);
      expect(counts['Hello']!.slice(from).every((n) => n === 1)).toBe(true);
    });

    it('I15 with calls: one work log and one live text while streaming, then one saved group and one text on every commit', async () => {
      const running = callOf();
      const done = callOf({ status: 'done', ms: 400 });
      const chunks = nd({ type: 'call', call: running }, { type: 'call', call: done }, { type: 'text', text: 'Hello ' }, { type: 'text', text: 'world' });
      const r: { reply?: ReturnType<typeof serve>['reply'] } = {};
      r.reply = serve({ post: () => r.reply!(chunks, 'done', { ...saved([done]), text: 'Hello world' }, 'application/x-ndjson')() }).reply;
      const { counts, probe } = mount();
      probe('Hello world');
      probe('atlas/x.md');
      await screen.findByText('Ask anything about this job');
      typeIn('Tell me more');
      fireEvent.keyDown(box(), { key: 'Enter' });
      await waitFor(() => expect(screen.getByRole('button', { name: /Rea(ding|d) atlas\/x\.md/ })).toBeTruthy());
      await waitFor(() => expect(screen.getByText('Hello world')).toBeTruthy());
      await waitFor(() => expect(copies()).toHaveLength(1));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy());
      await new Promise((r) => setTimeout(r, 100));
      expect(Math.max(...counts['Hello world']!)).toBe(1);
      expect(counts['Hello world']!.at(-1)).toBe(1);
      expect(Math.max(...counts['atlas/x.md']!)).toBe(1); // never a live group beside the saved one
      expect(counts['atlas/x.md']!.at(-1)).toBe(1);
      expect(screen.getAllByRole('button', { name: /^Read atlas\/x\.md/ })).toHaveLength(1);
    });

    it('text arriving while calls still run keeps the live header, not a failed summary', async () => {
      const a = callOf({ id: 'c1' }), b = callOf({ id: 'c2', source: 'web', sourceName: 'Web', tool: 'search', arg: 'acme' });
      const r: { reply?: ReturnType<typeof serve>['reply'] } = {};
      r.reply = serve({ post: () => r.reply!(nd({ type: 'call', call: a }, { type: 'call', call: b }, { type: 'text', text: 'Hello' }), 'drop', {}, 'application/x-ndjson')() }).reply;
      mount();
      await screen.findByText('Ask anything about this job');
      typeIn('Hi');
      fireEvent.keyDown(box(), { key: 'Enter' });
      await screen.findByText('Hello');
      expect(document.body.textContent).not.toMatch(/failed|Tried/);
      expect(screen.getByRole('button', { name: /Searching the web for/ })).toBeTruthy();
    });

    it('Working for stays while the answer streams and goes when the saved row lands', async () => {
      const r: { reply?: ReturnType<typeof serve>['reply'] } = {};
      r.reply = serve({ post: () => r.reply!(nd({ type: 'text', text: 'Hello ' }, { type: 'text', text: 'world' }), 'done', {}, 'application/x-ndjson')() }).reply;
      mount();
      await screen.findByText('Ask anything about this job');
      typeIn('Hi');
      fireEvent.keyDown(box(), { key: 'Enter' });
      await screen.findByText('Hello');
      expect(screen.getByText(/^Working for \d+s$/)).toBeTruthy();
      await waitFor(() => expect(screen.getByText('Hello world')).toBeTruthy());
      await findCopy();
      await waitFor(() => expect(screen.queryByText(/^Working for/)).toBeNull());
    });

    it('events that are not objects with a known type are ignored', async () => {
      const chunks = ['null\n', '7\n', '{"type":"mystery"}\n', '{"type":"call"}\n', '{"type":"text","text":5}\n', ...nd({ type: 'text', text: 'Fine' })];
      const r: { reply?: ReturnType<typeof serve>['reply'] } = {};
      r.reply = serve({ post: () => r.reply!(chunks, 'done', { text: 'Fine' }, 'application/x-ndjson')() }).reply;
      mount();
      await screen.findByText('Ask anything about this job');
      typeIn('Hi');
      fireEvent.keyDown(box(), { key: 'Enter' });
      expect(await screen.findByText('Fine')).toBeTruthy();
      expect(screen.queryByText("Couldn't get an answer.")).toBeNull();
    });

    it('I15 dropped read: the partial text stays while the server is busy, then one copy when the row lands', async () => {
      // The server keeps answering after the body is cut: busy from the POST on.
      const s: { st?: ReturnType<typeof serve>['st'] } = {};
      const { st, reply } = serve({ post: () => { s.st!.busy = true; return reply(['Partial answer'], 'drop')(); } });
      s.st = st;
      const { counts, probe } = mount();
      probe('Partial answer');
      await screen.findByText('Ask anything about this job');
      typeIn('Why?');
      fireEvent.keyDown(box(), { key: 'Enter' });
      await waitFor(() => expect(screen.getByText('Partial answer')).toBeTruthy());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy());
      await new Promise((r) => setTimeout(r, 150)); // the cut has ended the send; the poll has not yet seen the row
      expect(screen.getByText('Partial answer')).toBeTruthy();
      expect(screen.getAllByText('Why?')).toHaveLength(1);
      st.busy = false;
      st.rows = [...st.rows, msg(9, 'assistant', 'Partial answer, and the rest')];
      await waitFor(() => expect(screen.getByText('Partial answer, and the rest')).toBeTruthy(), { timeout: 4000 });
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());
      expect(Math.max(...counts['Partial answer']!)).toBe(1);
      expect(counts['Partial answer']!.at(-1)).toBe(1);
    });

    it('I15: a poll that finds the server done with no saved row drops the partial text', async () => {
      const s: { st?: ReturnType<typeof serve>['st'] } = {};
      const { st, reply } = serve({ post: () => { s.st!.busy = true; return reply(['Lost words'], 'drop')(); } });
      s.st = st;
      mount();
      await screen.findByText('Ask anything about this job');
      typeIn('Why?');
      fireEvent.keyDown(box(), { key: 'Enter' });
      await waitFor(() => expect(screen.getByText('Lost words')).toBeTruthy());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy());
      await new Promise((r) => setTimeout(r, 150)); // the cut has ended the send; the server is still busy
      expect(screen.getByText('Lost words')).toBeTruthy();
      st.busy = false; // the reply row was never saved
      await waitFor(() => expect(screen.queryByText('Lost words')).toBeNull(), { timeout: 4000 });
    });

    it('a finished reply is not shown again as live when another client starts a question', async () => {
      const { st } = serve();
      const { counts, probe, qc } = mount();
      probe('Hello world');
      await screen.findByText('Ask anything about this job');
      typeIn('Tell me more');
      fireEvent.keyDown(box(), { key: 'Enter' });
      await findCopy();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy());
      st.busy = true;
      st.rows = [...st.rows, msg(9, 'user', 'From another tab')];
      void qc.invalidateQueries({ queryKey: ['chat', 101] }); // the other client's change is seen
      await screen.findByText('From another tab', {}, { timeout: 4000 });
      await screen.findByRole('button', { name: 'Stop' });
      expect(counts['Hello world']!.at(-1)).toBe(1);
    });
  });

  it('rows with no trace field (an older API) render the answer with no work log', async () => {
    const { trace: _t, ...bare } = msg(2, 'assistant', 'Old answer');
    serve({ rows: [msg(1, 'user', 'Q'), bare as ChatMessage] });
    mount();
    expect(await screen.findByText('Old answer')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Read|Search/ })).toBeNull();
  });

  it('an error row shows the callout, and Try again posts {retry:true}', async () => {
    const { hits } = serve({ rows: [msg(1, 'user', 'Why?'), msg(2, 'assistant', '', { outcome: 'error', error: "The AI didn't answer within 3 minutes." })] });
    mount();
    expect(await screen.findByText("Couldn't get an answer.")).toBeTruthy();
    expect(screen.getByText("The AI didn't answer within 3 minutes.", { exact: false })).toBeTruthy();
    expect(screen.getByText('Your question is kept.')).toBeTruthy(); // its own line: a reason without a full stop cannot run into it
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(hits).toContainEqual({ method: 'POST', path: '/api/jobs/101/chat', body: { retry: true } }));
  });

  it('a question left with no reply (the API restarted) offers Try again, which retries it', async () => {
    const { hits } = serve({ rows: [msg(1, 'user', 'Why?')] });
    mount();
    expect(await screen.findByText('No answer came back.')).toBeTruthy();
    expect(screen.getByText(/Your question is kept\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(hits).toContainEqual({ method: 'POST', path: '/api/jobs/101/chat', body: { retry: true } }));
    expect(screen.queryByText('No answer came back.')).toBeNull();
    expect(await findCopy()).toBeTruthy();
    expect(screen.getAllByText('Hello world')).toHaveLength(1);
    expect(screen.queryByText('No answer came back.')).toBeNull();
  });

  it('a question whose reply is still coming elsewhere (busy) offers no Try again', async () => {
    serve({ rows: [msg(1, 'user', 'Why?')], busy: true });
    mount();
    expect(await screen.findByText('Why?')).toBeTruthy();
    expect(screen.queryByText('No answer came back.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('a streamed chunk keeps the scroll where the reader left it, and follows when at the bottom', async () => {
    serve({ rows: [msg(1, 'user', 'Old?'), msg(2, 'assistant', 'Old answer')], post: () => new Promise(() => undefined) as never });
    const view = mount();
    await screen.findByText('Old answer');
    const el = view.container.querySelector('.overflow-auto') as HTMLDivElement;
    let height = 1000;
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 200 });
    el.scrollTop = 100; // scrolled up to reread
    fireEvent.scroll(el);
    height = 1200;
    view.qc.setQueryData(['chat', 101], { messages: [msg(1, 'user', 'Old?'), msg(2, 'assistant', 'Old answer'), msg(3, 'user', 'New?')], busy: true });
    await screen.findByText('New?');
    expect(el.scrollTop).toBe(100);
    el.scrollTop = 1000; // back at the bottom
    fireEvent.scroll(el);
    height = 1400;
    view.qc.setQueryData(['chat', 101], { messages: [msg(1, 'user', 'Old?'), msg(2, 'assistant', 'Old answer'), msg(3, 'user', 'New?'), msg(4, 'assistant', 'New answer')], busy: false });
    await screen.findByText('New answer');
    expect(el.scrollTop).toBe(1400);
  });

  it('a tab shown again after its reply landed while hidden scrolls to the newest text', async () => {
    serve({ rows: [msg(1, 'user', 'Old?'), msg(2, 'assistant', 'Old answer')] });
    const qc = testQueryClient(false);
    const ui = (hidden: boolean) => <QueryClientProvider client={qc}><SideChat jobId={101} hidden={hidden} onAddSource={() => undefined} onManageSources={() => undefined} onClose={() => undefined} /></QueryClientProvider>;
    const view = render(ui(false));
    await screen.findByText('Old answer');
    const el = view.container.querySelector('.overflow-auto') as HTMLDivElement;
    let height = 1000;
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 200 });
    el.scrollTop = 800;
    fireEvent.scroll(el);
    view.rerender(ui(true));
    // A display:none scroller ignores scrollTop: the reply that lands while hidden moves nothing.
    height = 1400;
    qc.setQueryData(['chat', 101], { messages: [msg(1, 'user', 'Old?'), msg(2, 'assistant', 'Old answer'), msg(3, 'user', 'New?'), msg(4, 'assistant', 'New answer')], busy: false });
    await screen.findByText('New answer');
    el.scrollTop = 800;
    view.rerender(ui(false));
    expect(el.scrollTop).toBe(1400);
  });

  it('a hidden tab reads neither the job nor the apply run; it reads them when shown', async () => {
    serve();
    let jobGets = 0;
    let runGets = 0;
    server.use(
      http.get('*/api/jobs/:id', () => { jobGets++; return HttpResponse.json(detail(101, { company: CO, applying: { runId: 9, state: 'waiting' } })); }),
      http.get('*/api/apply/runs/:id', () => { runGets++; return HttpResponse.json({ id: 9, jobId: 101, state: 'waiting', questions: [essay] }); }),
    );
    const qc = testQueryClient(false);
    const ui = (hidden: boolean) => <QueryClientProvider client={qc}><SideChat jobId={101} hidden={hidden} onAddSource={() => undefined} onManageSources={() => undefined} onClose={() => undefined} /></QueryClientProvider>;
    const view = render(ui(true));
    await waitFor(() => expect(qc.getQueryData(['chat', 101])).toBeTruthy());
    await new Promise((r) => setTimeout(r, 100));
    expect([jobGets, runGets]).toEqual([0, 0]);
    view.rerender(ui(false));
    expect(await screen.findByText(`💬 Context from · ${CO} · Engineer`, { exact: false })).toBeTruthy();
    expect(await screen.findByRole('button', { name: /Ask about: Why do you want to work here\?/ })).toBeTruthy();
  });

  it('a tab shown again reads the chat at once: a reply started elsewhere while it was hidden shows Stop', async () => {
    const { st } = serve({ rows: [msg(1, 'user', 'Old?'), msg(2, 'assistant', 'Old answer')] });
    const qc = testQueryClient(false);
    const ui = (hidden: boolean) => <QueryClientProvider client={qc}><SideChat jobId={101} hidden={hidden} onAddSource={() => undefined} onManageSources={() => undefined} onClose={() => undefined} /></QueryClientProvider>;
    const view = render(ui(false));
    await screen.findByText('Old answer');
    view.rerender(ui(true));
    st.rows.push(msg(3, 'user', 'From the other window?'));
    st.busy = true;
    view.rerender(ui(false));
    expect(await screen.findByRole('button', { name: 'Stop' }, { timeout: 1000 })).toBeTruthy();
  });

  it('a tab hidden at mount shows no research chip and no suggestions until its job loads', async () => {
    serve({ job: { companyResearch: { research: { facts: [{ key: 'k', value: 'v', asOf: null, sources: [] }] } } } as never });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.get('*/api/jobs/:id', async () => { await gate; return HttpResponse.json(detail(101, { company: CO, companyResearch: { research: { facts: [{ key: 'k', value: 'v', asOf: null, sources: [] }] } } } as never)); }));
    const qc = testQueryClient(false);
    const ui = (hidden: boolean) => <QueryClientProvider client={qc}><SideChat jobId={101} hidden={hidden} onAddSource={() => undefined} onManageSources={() => undefined} onClose={() => undefined} /></QueryClientProvider>;
    const view = render(ui(true));
    await screen.findByText('Ask anything about this job');
    view.rerender(ui(false));
    fireEvent.click(screen.getByRole('button', { name: /contexts available/ }));
    expect(screen.queryByText('Research not done yet')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Why do you want to work at/ })).toBeNull();
    release();
    expect(await screen.findByText('1 fact')).toBeTruthy();
    expect(screen.getByRole('button', { name: `Why do you want to work at ${CO}?` })).toBeTruthy();
  });

  it('a reply that ends while its tab is hidden is saved once and shown once, with no Stop, when the tab is shown', async () => {
    serve();
    const qc = testQueryClient(false);
    const ui = (hidden: boolean) => <QueryClientProvider client={qc}><SideChat jobId={101} hidden={hidden} onAddSource={() => undefined} onManageSources={() => undefined} onClose={() => undefined} /></QueryClientProvider>;
    const view = render(ui(false));
    await screen.findByText('Ask anything about this job');
    typeIn('Why?');
    fireEvent.keyDown(box(), { key: 'Enter' });
    await screen.findByText('Hello', { exact: false });
    view.rerender(ui(true));
    await waitFor(() => expect(qc.getQueryData<{ messages: ChatMessage[] }>(['chat', 101])?.messages.at(-1)?.role).toBe('assistant'));
    await new Promise((r) => setTimeout(r, 50));
    view.rerender(ui(false));
    expect(await findCopy()).toBeTruthy();
    expect(screen.getAllByText('Hello world')).toHaveLength(1);
    expect(screen.getAllByText('Why?')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it('sending after scrolling up follows the new question and reply', async () => {
    serve({ rows: [msg(1, 'user', 'Old?'), msg(2, 'assistant', 'Old answer')] });
    const view = mount();
    await screen.findByText('Old answer');
    const el = view.container.querySelector('.overflow-auto') as HTMLDivElement;
    let height = 1000;
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 200 });
    el.scrollTop = 100;
    fireEvent.scroll(el);
    height = 1300;
    typeIn('New?');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(await screen.findByText('Hello world')).toBeTruthy();
    expect(el.scrollTop).toBe(1300);
  });

  it('a retry hides the old error callout while the new reply streams, and ends with one reply', async () => {
    serve({ rows: [msg(1, 'user', 'Why?'), msg(2, 'assistant', '', { outcome: 'error', error: 'boom.' })] });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Hello')).toBeTruthy(); // streaming: the refetch has not run yet
    expect(screen.queryByText("Couldn't get an answer.")).toBeNull();
    expect(await screen.findByText('Hello world')).toBeTruthy();
    expect(await findCopy()).toBeTruthy();
    expect(screen.queryByText("Couldn't get an answer.")).toBeNull();
  });

  it('says "1 fact" for one fact', async () => {
    serve({ job: { companyResearch: company({ research: { ...company().research!, facts: company().research!.facts.slice(0, 1) } }) } });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /contexts available/ }));
    expect(await screen.findByText('1 fact')).toBeTruthy();
  });

  it('sends nothing before the chat has loaded', async () => {
    const { hits } = serve();
    mount();
    typeIn('too early');
    fireEvent.keyDown(box(), { key: 'Enter' });
    await screen.findByText('Ask anything about this job');
    expect(hits).toEqual([]);
    expect(box().value).toBe('too early');
  });

  it('Try again is only on the newest error row', async () => {
    const err = (id: number) => msg(id, 'assistant', '', { outcome: 'error', error: 'boom.' });
    serve({ rows: [msg(1, 'user', 'a'), err(2), msg(3, 'user', 'b'), err(4)] });
    mount();
    await screen.findAllByText("Couldn't get an answer.");
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  });

  it('a stopped reply of only whitespace offers no Copy', async () => {
    serve({ rows: [msg(1, 'user', 'Why?'), msg(2, 'assistant', '\n', { outcome: 'stopped' })] });
    mount();
    expect(await screen.findByText('Stopped.')).toBeTruthy();
    expect(copies()).toHaveLength(0);
  });

  it('a stopped row shows Stopped. and its text', async () => {
    serve({ rows: [msg(1, 'user', 'Why?'), msg(2, 'assistant', 'Because', { outcome: 'stopped' })] });
    mount();
    expect(await screen.findByText('Because')).toBeTruthy();
    expect(screen.getByText('Stopped.')).toBeTruthy();
  });

  it('Copy writes the reply text and shows a check', async () => {
    serve({ rows: [msg(1, 'user', 'Why?'), msg(2, 'assistant', 'Because\n\nof pay')] });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mount();
    const btn = await findCopy();
    await act(async () => { fireEvent.click(btn); }); // the clipboard promise settles inside act
    expect(writeText).toHaveBeenCalledWith('Because\n\nof pay');
    expect(lastCopy().querySelector('svg.lucide-check')).toBeTruthy();
    await act(async () => { await new Promise((r) => setTimeout(r, 1600)); });
    expect(lastCopy().querySelector('svg.lucide-copy')).toBeTruthy(); // back after a moment
  });

  it('C10: an answer renders as text', async () => {
    const t = '![x](https://e.example/?q=secret) <img src=https://e.example/a>';
    serve({ rows: [msg(1, 'user', 'Why?'), msg(2, 'assistant', t)] });
    const { container } = mount();
    expect(await screen.findByText(t)).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
  });

  it('the note opens the answer', async () => {
    serve({ rows: [msg(1, 'user', 'Why?'), msg(2, 'assistant', 'Because.', saved([], [{ key: 'reports', name: 'Reports' }]))] });
    const { container } = mount();
    await screen.findByText('Because.');
    const answer = container.querySelector('[data-answer]')!;
    expect(answer.textContent!.startsWith('Your reports were not available (the server did not start), so this answer uses the job post, the research and your resume.')).toBe(true);
  });

  it('a reload mid-answer shows no live group and one saved group after', async () => {
    const calls = [callOf({ id: 'a', status: 'done', ms: 100 }), callOf({ id: 'b', status: 'done', ms: 100, arg: 'atlas/y.md' })];
    const { st } = serve({ rows: [msg(1, 'user', 'Why?')], busy: true });
    mount();
    await screen.findByText('Why?');
    expect(screen.queryByRole('region', { name: 'Tool calls' })).toBeNull();
    expect(screen.queryByText(/read 2 files/)).toBeNull();
    st.busy = false;
    st.rows.push(msg(2, 'assistant', 'Answer', saved(calls)));
    await screen.findByText('Answer', {}, { timeout: 4000 });
    expect(screen.getAllByText('Read 2 files', { exact: false })).toHaveLength(1);
  });

  it('an error row keeps its rows above the card', async () => {
    const calls = [callOf({ status: 'done', ms: 100 })];
    serve({ rows: [msg(1, 'user', 'Why?'), msg(2, 'assistant', '', { outcome: 'error', error: 'boom.', ...saved(calls) })] });
    mount();
    const card = await screen.findByText("Couldn't get an answer.");
    const row = screen.getByRole('button', { name: /^Read atlas\/x\.md/ });
    expect(row.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the empty state names reports only when the reports source is available', async () => {
    serve({ sources: [] });
    mount();
    expect(await screen.findByText('The AI reads the post, the company research, the score and your resume, and can search the web. Paste a question from the application to get a draft.')).toBeTruthy();
  });

  describe('meta row', () => {
    afterEach(() => { act(() => setChatMeta('hover')); });
    it('is hover-only by default and always visible when the setting says so', async () => {
      serve({ rows: [msg(1, 'user', 'Why?'), msg(2, 'assistant', 'Because')] });
      mount();
      await screen.findByText('Because');
      expect(lastCopy().parentElement!.className).toContain('opacity-0');
      act(() => setChatMeta('always'));
      expect(lastCopy().parentElement!.className).not.toContain('opacity-0');
    });
    it('puts time then copy for you and copy then time for the answer', async () => {
      serve({ rows: [msg(1, 'user', 'Why?'), msg(2, 'assistant', 'Because')] });
      mount();
      await screen.findByText('Because');
      const order = (side: string) => [...document.querySelector(`[data-side="${side}"]`)!.children].map((c) => c.tagName);
      expect(order('user')).toEqual(['TIME', 'BUTTON']);
      expect(order('assistant')).toEqual(['BUTTON', 'TIME']);
    });
  });

  it('Clear asks to confirm, then deletes; Cancel deletes nothing', async () => {
    const { hits } = serve({ rows: [msg(1, 'user', 'Why?')] });
    mount();
    await screen.findByText('Why?');
    fireEvent.click(screen.getByRole('button', { name: 'Clear this chat' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(hits).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Clear this chat' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(hits).toEqual([{ method: 'DELETE', path: '/api/jobs/101/chat', body: null }]));
  });

  it('shows what the AI reads, and the research-running note', async () => {
    serve({ job: { notes: 'call Sam', progress: { step: 3, label: 'x', phase: 'researching' }, companyResearch: company() }, resume: 'cv.pdf' });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /contexts available/ }));
    for (const c of ['Job post', '3 facts', '7/10', 'cv.pdf']) expect(await screen.findByText(c)).toBeTruthy();
    expect(screen.getByText('Company research is still running. Answers use the post, the score and your resume until it finishes.')).toBeTruthy();
  });

  it('with no research, score or resume: only the post and "Research not done yet", no note', async () => {
    serve({ job: { score: null, notes: '  ', companyResearch: null }, resume: null });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /contexts available/ }));
    expect(await screen.findByText('Research not done yet')).toBeTruthy();
    for (const c of ['Score', 'Your resume', /still running/]) expect(screen.queryByText(c)).toBeNull();
  });

  it('an essay question chip puts the draft request in the composer; a text question has no chip', async () => {
    serve();
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Ask about: Why do you want to work here?' }));
    expect(box().value).toBe('Draft an answer to: Why do you want to work here?');
    expect(screen.queryByRole('button', { name: /Salary/ })).toBeNull();
  });

  it('chips come from the job\'s own open run, also when it is not the one running now', async () => {
    serve({ run: { state: 'stopped' } });
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: { id: 4, jobId: 555, state: 'running' }, queue: [], finished: [{ id: 9, jobId: 101, state: 'stopped' }], paused: false, needsYou: 1, enabled: true })));
    mount();
    expect(await screen.findByRole('button', { name: 'Ask about: Why do you want to work here?' })).toBeTruthy();
  });

  it('while Apply for me is off the run is not read and no essay chip shows (the on arm is the chip test above)', async () => {
    serve();
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: { id: 9, jobId: 101, state: 'waiting' }, queue: [], finished: [], paused: false, needsYou: 0, enabled: false })));
    let runGets = 0;
    server.use(http.get('*/api/apply/runs/:id', () => { runGets++; return HttpResponse.json({ id: 9, jobId: 101, state: 'waiting', questions: [essay] }); }));
    const off = mount();
    await off.findByText(`💬 Context from · ${CO} · Senior Engineer`);
    await new Promise((r) => setTimeout(r, 100));
    expect(runGets).toBe(0);
    expect(screen.queryByRole('button', { name: /^Ask about:/ })).toBeNull();
  });

  it.each(['queued', 'confirm'] as const)('a %s run (no questions to ask) is not read for chips', async (state) => {
    serve({ run: { state } });
    let runGets = 0;
    server.use(http.get('*/api/apply/runs/:id', () => { runGets++; return HttpResponse.json({ id: 9, jobId: 101, state, questions: [] }); }));
    mount();
    await screen.findByText(`💬 Context from · ${CO} · Senior Engineer`);
    await new Promise((r) => setTimeout(r, 100));
    expect(runGets).toBe(0);
  });

  it('a server error (the reply may still be coming) keeps the live bubble while the chat is busy', async () => {
    const { st } = serve({ rows: [msg(1, 'user', 'Old?'), msg(2, 'assistant', 'Old answer')] });
    server.use(http.post('*/api/jobs/:id/chat', () => {
      st.rows.push(msg(3, 'user', 'Mine?')); // saved before a proxy answered 502
      st.busy = true;
      return HttpResponse.json({ message: 'Bad gateway' }, { status: 502 });
    }));
    const view = mount();
    await screen.findByText('Old answer');
    typeIn('Mine?');
    fireEvent.keyDown(box(), { key: 'Enter' });
    await screen.findByText('Bad gateway');
    expect(await screen.findByText(/^Working for \d+s$/)).toBeTruthy(); // the live reply, beside the saved answer
    expect(view.container.querySelectorAll('[data-answer]')).toHaveLength(1);
  });

  it('no chips when the apply run is for another job', async () => {
    serve({ run: null });
    mount();
    await screen.findByText('Ask anything about this job');
    expect(screen.queryByRole('button', { name: /^Ask about:/ })).toBeNull();
  });

  it('409 keeps the typed text and toasts', async () => {
    serve({ post: () => HttpResponse.json({ message: 'A reply is still coming.' }, { status: 409 }) });
    mount();
    await screen.findByText('Ask anything about this job');
    typeIn('keep me');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('A reply is still coming.')).toBeTruthy();
    expect(box().value).toBe('keep me');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it('a send refused because another window\'s reply is coming leaves no unsaved question or empty reply on screen', async () => {
    const { st } = serve({ rows: [msg(1, 'user', 'Old?'), msg(2, 'assistant', 'Old answer')] });
    server.use(http.post('*/api/jobs/:id/chat', () => {
      // Another window started a reply: the server is busy and saved nothing for this POST.
      st.rows.push(msg(3, 'user', 'Their question?'));
      st.busy = true;
      return HttpResponse.json({ message: 'A reply is still coming.' }, { status: 409 });
    }));
    const view = mount();
    await screen.findByText('Old answer');
    typeIn('Mine?');
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(box().value).toBe('Mine?')); // the refusal hands the text back (a toast may linger from an earlier test)
    expect(await screen.findByText('Their question?')).toBeTruthy();
    expect(screen.queryAllByText('Mine?', { selector: 'p' })).toHaveLength(0); // no unsaved question bubble
    expect(view.container.querySelectorAll('[data-answer]')).toHaveLength(1); // only the saved answer
    expect(screen.queryByText(/^Working for/)).toBeNull(); // no live reply
  });

  it('Enter sends, Shift+Enter does not, a blank box does not', async () => {
    const { hits } = serve();
    mount();
    await screen.findByText('Ask anything about this job');
    typeIn('   ');
    fireEvent.keyDown(box(), { key: 'Enter' });
    typeIn('hi');
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true });
    await new Promise((r) => setTimeout(r, 100)); // a send would have reached the server by now
    expect(hits).toEqual([]);
    expect(box().value).toBe('hi');
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(hits).toEqual([{ method: 'POST', path: '/api/jobs/101/chat', body: { text: 'hi' } }]));
    expect(box().value).toBe('');
  });

  it('no Stop while the chat is still loading or idle', async () => {
    serve();
    mount();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull(); // rows not loaded yet
    await screen.findByText('Ask anything about this job');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it('Send is disabled and Stop shown while a reply streams; Stop posts', async () => {
    const { hits } = serve({ busy: true });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    typeIn('while busy');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBe('true');
    await waitFor(() => expect(hits).toContainEqual({ method: 'POST', path: '/api/jobs/101/chat/stop', body: null }));
    expect(hits.filter((h) => h.path === '/api/jobs/101/chat')).toEqual([]); // Enter while a reply is coming sends nothing
  });

  describe('a job that is not there (a link to a deleted one)', () => {
    const notice = async (id: number, onClose = vi.fn()) => {
      mount(id, onClose);
      expect(await screen.findByRole('heading', { name: "This job isn't here any more" })).toBeTruthy();
      expect(screen.getByText(`Job #${id}`)).toBeTruthy();
      expect(screen.getByRole('status').textContent).toBe('The chat in this link belonged to a job that was deleted.');
      expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(2); // the head's and the notice's, as in the agreed layout
      expect(screen.queryByRole('button', { name: 'Clear this chat' })).toBeNull();
      return onClose;
    };
    it('the chat answers 404: title, job number, what happened, Close', async () => { serve({ chatStatus: 404 }); await notice(101); });
    it('the job answers 404: the same notice', async () => {
      serve();
      server.use(http.get('*/api/jobs/:id', () => HttpResponse.json({ message: 'gone' }, { status: 404 })));
      await notice(101);
    });
    it('each Close asks the panel to close this chat', async () => {
      serve({ chatStatus: 404 });
      const onClose = await notice(101);
      const [head, body] = screen.getAllByRole('button', { name: 'Close' });
      fireEvent.click(head);
      fireEvent.click(body);
      expect(onClose).toHaveBeenCalledTimes(2);
    });
    it.each([500, 503, 403])('a %i from the chat is not this notice: the chat stays, with its error and Retry', async (status) => {
      serve({ chatStatus: status });
      mount();
      expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
      expect(screen.queryByRole('heading', { name: "This job isn't here any more" })).toBeNull();
      expect(screen.queryByText(/belonged to a job that was deleted/)).toBeNull();
    });
    it('a 503 from the job is not this notice either', async () => {
      serve();
      let asked = 0;
      server.use(http.get('*/api/jobs/:id', () => { asked += 1; return HttpResponse.json({ message: 'down' }, { status: 503 }); }));
      mount();
      await waitFor(() => expect(asked).toBe(1));
      await act(async () => { await new Promise((r) => setTimeout(r, 100)); }); // the failure has landed (the chat's own answer takes 30 ms)
      expect(screen.getByRole('button', { name: 'Clear this chat' })).toBeTruthy();
      expect(screen.queryByRole('heading', { name: "This job isn't here any more" })).toBeNull();
    });
  });

  it(`a 404 reads "This job isn't here any more"; another error shows a Retry`, async () => {
    serve({ chatStatus: 404 });
    const a = mount();
    expect(await screen.findByText("This job isn't here any more")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    a.unmount();
    serve({ chatStatus: 500 });
    mount();
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.getByText(/gone/)).toBeTruthy();
  });
});
