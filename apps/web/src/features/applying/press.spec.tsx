import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import type { ApplyData, ApplyRunDetail, ApplyRunView, Question, ReviewInfo } from '@jh/shared';
import { server } from '../../test/setup';
import { testQueryClient } from '../../test/fixtures';
import { Shortcuts } from '@/features/shell/Shortcuts';
import { ApplyPanel, type PanelMode } from './ApplyPanel';
import { ApplyingPage } from './ApplyingPage';
import { TIMES, useGuard } from './press';
import { ConfirmButton } from '@/components/ui/confirm-button';

// The rule itself, with its real waits (every other spec runs without them).
const REAL = { stood: 800, quiet: 500, scrolled: 300, stop: 300, late: 2000 };
const NONE = { stood: 0, quiet: 0, scrolled: 0, stop: 0, late: 0 };
beforeEach(() => { Object.assign(TIMES, REAL); });
afterEach(() => { Object.assign(TIMES, NONE); vi.restoreAllMocks(); });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Stood long enough, and no other press lately. */
const settle = () => wait(900);

describe('the rule', () => {
  const go = vi.fn(), other = vi.fn();
  function Host({ sig = 'a', label = 'Go' }) {
    useGuard();
    return (<><div data-guard data-sig={sig}><button onClick={go}>{label}</button><button onClick={other}>Also</button></div><button>Free</button></>);
  }
  const b = (name = 'Go') => screen.getByRole('button', { name });
  const tap = (el: Element) => { fireEvent.pointerDown(el); fireEvent.click(el, { detail: 1 }); };
  beforeEach(() => { go.mockReset(); other.mockReset(); });

  it('takes no press as the button appears, and takes one once it has stood', async () => {
    render(<Host />);
    tap(b());
    expect(go).not.toHaveBeenCalled();
    await settle();
    tap(b());
    expect(go).toHaveBeenCalledOnce();
  });

  it('a button that moved takes no press of a finger until it has stood again; a key has no finger', async () => {
    let y = 500;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(10, y, 100, 36));
    render(<Host />);
    await settle();
    y = 540;
    tap(b());
    expect(go).not.toHaveBeenCalled();
    fireEvent.click(b()); // detail 0: Enter or Space
    expect(go).toHaveBeenCalledOnce();
    await settle();
    tap(b());
    expect(go).toHaveBeenCalledTimes(2);
  });

  it('a button that was covered takes no press of a finger until it has stood uncovered', async () => {
    let cover: Element | null = document.body;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(10, 500, 100, 36));
    document.elementFromPoint = () => cover ?? screen.getByRole('button', { name: 'Go' });
    try {
      render(<Host />);
      await settle();
      cover = null; // the message went: the same place, and only now in sight
      tap(b());
      expect(go).not.toHaveBeenCalled();
      await settle();
      tap(b());
      expect(go).toHaveBeenCalledOnce();
    } finally { delete (document as { elementFromPoint?: unknown }).elementFromPoint; }
  });

  it('a held Enter or Space repeats nothing', async () => {
    render(<Host />);
    expect(fireEvent.keyDown(b(), { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(b(), { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(b(), { key: ' ', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(b('Free'), { key: 'Enter', repeat: true })).toBe(true);
  });

  it.each<[string, { sig?: string; label?: string }]>([['the state it acts on', { sig: 'b' }], ['its words', { label: 'Go on' }]])('a change of %s is a new button', async (_, next) => {
    const { rerender } = render(<Host />);
    await settle();
    rerender(<Host {...next} />);
    tap(b(next.label ?? 'Go'));
    fireEvent.click(b(next.label ?? 'Go'));
    expect(go).not.toHaveBeenCalled();
  });

  it('a press within half a second of one on another thing is dropped, wherever that one landed; on the same button it is not', async () => {
    render(<Host />);
    await settle();
    for (const first of [b('Free'), b('Also'), document.body]) {
      fireEvent.pointerDown(first);
      tap(b());
      expect(go).not.toHaveBeenCalled();
      await wait(600);
    }
    tap(b());
    tap(b());
    expect(go).toHaveBeenCalledTimes(2);
  });

  it('Stop is one button in every state: another press does not spend it, a change under it neither, and 300 ms in place is enough', async () => {
    const stop = vi.fn();
    function S({ sig, label }: { sig: string; label: string }) {
      useGuard();
      return (<><div data-guard data-sig={sig}><button data-stop="1" title={label} onClick={stop}>{label}</button></div><button>Free</button></>);
    }
    const { rerender } = render(<S sig="1|running" label="Stop" />);
    tap(b('Stop'));
    expect(stop).not.toHaveBeenCalled();
    await wait(400);
    rerender(<S sig="1|review" label="Stop" />);
    fireEvent.pointerDown(b('Free'));
    tap(b('Stop'));
    expect(stop).toHaveBeenCalledOnce();
  });

  it('a move by the person\'s own scroll asks 300 ms of stillness, any other move 800', async () => {
    let y = 500;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(10, y, 100, 36));
    render(<Host />);
    await settle();
    y = 440; // nothing the person did
    fireEvent.scroll(document);
    await wait(400);
    tap(b());
    expect(go).not.toHaveBeenCalled();
    await settle();
    for (const by of [() => fireEvent.wheel(document.body), () => fireEvent.touchMove(document.body), () => fireEvent.keyDown(document.body, { key: 'PageDown' })]) {
      by();
      y -= 60;
      fireEvent.scroll(document);
      go.mockReset();
      await wait(400);
      tap(b());
      expect(go).toHaveBeenCalledOnce();
      await wait(600);
    }
  }, 15_000);

  it('a label that changes by itself under a fixed data-sig is the same button', async () => {
    const { rerender } = render(<div data-guard><Fixed label="3" /></div>);
    function Fixed({ label }: { label: string }) { useGuard(); return <button data-sig="armed" onClick={go}>{label}</button>; }
    await settle();
    rerender(<div data-guard><Fixed label="3" /></div>);
    screen.getByRole('button').textContent = '2';
    tap(screen.getByRole('button'));
    expect(go).toHaveBeenCalledOnce();
  });

  it('reduced motion: "Apply anyway" counts down in its label and still takes its second press', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(() => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
    function C() { useGuard(); return <div data-guard><ConfirmButton label="Apply anyway" onConfirm={go} /></div>; }
    render(<C />);
    await settle();
    tap(screen.getByRole('button'));
    await wait(1300);
    expect(screen.getByRole('button').textContent).toContain('4');
    tap(screen.getByRole('button'));
    expect(go).toHaveBeenCalledOnce();
  });

  it('a card that came where an answered one stood takes its first press after 2 s, or once the person has been in it', async () => {
    function L({ card }: { card: string }) {
      useGuard();
      return <div data-guard><div data-card={card} data-late={card}><input aria-label="Answer" /><button data-late={card} onClick={go}>Go</button></div></div>;
    }
    const { rerender } = render(<L card="c1" />);
    await settle();
    tap(b());
    expect(go).not.toHaveBeenCalled(); // 900 ms
    fireEvent.click(b()); // a key has no finger
    expect(go).toHaveBeenCalledOnce();
    await wait(1300);
    tap(b());
    expect(go).toHaveBeenCalledTimes(2);
    rerender(<L card="c2" />);
    await settle();
    fireEvent.pointerDown(b()); // the second press itself is not being in the card
    tap(b());
    expect(go).toHaveBeenCalledTimes(2);
    fireEvent.focusIn(screen.getByRole('textbox'));
    await wait(600);
    tap(b());
    expect(go).toHaveBeenCalledTimes(3);
  });

  it('a refused press shows on the button, and only there', async () => {
    const animate = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    try {
      render(<Host />);
      tap(b());
      expect(go).not.toHaveBeenCalled();
      expect(animate).toHaveBeenCalledOnce();
      expect(animate.mock.contexts[0]).toBe(b());
      await settle();
      tap(b());
      expect(animate).toHaveBeenCalledOnce();
    } finally { delete (HTMLElement.prototype as { animate?: unknown }).animate; }
  });

  it('a button outside [data-guard] is left alone', () => {
    const free = vi.fn();
    render(<><Host /><button onClick={free}>Loose</button></>);
    tap(b('Loose'));
    expect(free).toHaveBeenCalledOnce();
  });
});

const AT = '2026-11-28T10:47:00.000Z';
const detail = (o: Partial<ApplyRunDetail> = {}): ApplyRunDetail => ({
  id: 1, jobId: 101, company: 'Acme', title: 'Engineer', score: 8, state: 'running', reason: null, turn: null, pos: null, filled: true, line: '', startedAt: AT, endedAt: null,
  jobBack: true, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1,
  appliedBefore: null, savedResume: null, ...o,
});
const q = (fieldId: string): Question => ({ fieldId, label: `Question ${fieldId}`, kind: 'text', options: [], required: true, reason: 'salary', context: null, draft: 'a draft', rememberable: true, placeholder: null, lookups: 0, folders: [] });
const review: ReviewInfo = { key: 'seen-1', page: 2, final: true, reason: 'always', unread: [], answered: 0, guessed: 0, fields: [], sentBefore: [] };
const view = (id: number, o: Partial<ApplyRunView> = {}) => ({ ...detail({ id, jobId: 100 + id, company: `Co${id}`, state: 'queued' }), ...o });

/** Every write the page makes, as "METHOD path body". */
function serve(d: ApplyRunDetail, apply: Partial<ApplyData> = {}) {
  const hits: string[] = [];
  const took = async ({ request }: { request: Request }) => {
    const u = new URL(request.url);
    hits.push(`${request.method} ${u.pathname}${u.search} ${await request.text()}`.trim());
    return HttpResponse.json({ id: 9, queued: [], skipped: [] });
  };
  server.use(
    http.get('*/api/apply/runs/:id', () => HttpResponse.json(d)),
    http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
    http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: true, needsYou: 0, ...apply })),
    http.get('*/api/jobs/:id', () => HttpResponse.json({ id: 101, url: 'https://jobs.test/1', status: 'applied' })),
    http.post('*/api/apply/*', took), http.post('*/api/apply/runs/:id/*', took), http.delete('*/api/apply/runs/:id', took),
  );
  return hits;
}
const panel = (mode: PanelMode = 'side', extra: object = {}) => (
  <QueryClientProvider client={testQueryClient()}><ApplyPanel runId={1} mode={mode} onMode={vi.fn()} onClose={vi.fn()} onOpenJob={vi.fn()} onSettings={vi.fn()} {...extra} /></QueryClientProvider>
);
const soon = () => new Date(Date.now() + 50_000).toISOString();

// Each place a button that acts can stand: the bar, a card, the two Take control spots, the run screen's header.
const BUTTONS: [string, PanelMode, () => Partial<ApplyRunDetail>][] = [
  ['Stop', 'side', () => ({})],
  ['Stop', 'expanded', () => ({})],
  ['Take control', 'side', () => ({})],
  ['Take control', 'expanded', () => ({})],
  ['Hand back to the agent', 'side', () => ({ state: 'waiting', control: 'user' })],
  ['Hand back to the agent', 'expanded', () => ({ state: 'waiting', control: 'user' })],
  ['Try again', 'side', () => ({ state: 'stopped', reason: 'no-apply' })],
  ['Take control and click Apply', 'expanded', () => ({ state: 'stopped', reason: 'no-apply' })],
  ['Start over', 'side', () => ({ state: 'stopped', reason: 'by-you' })],
  ['Close the form', 'side', () => ({ state: 'stopped', reason: 'by-you' })],
  ['Close now', 'side', () => ({ state: 'stopped', reason: 'by-you', closeAt: soon() })],
  ['Start over', 'side', () => ({ state: 'closed', reason: 'crash' })],
  ['Use this answer', 'side', () => ({ state: 'waiting', turn: 'question', questions: [q('f1')] })],
  ['leave it blank and stop before Submit', 'side', () => ({ state: 'waiting', turn: 'question', questions: [q('f1')] })],
  ['Take control to change something', 'expanded', () => ({ state: 'review', review })],
  ['Yes, it was sent', 'side', () => ({ state: 'confirm', endedAt: AT })],
  ['No', 'expanded', () => ({ state: 'confirm', endedAt: AT })],
];

describe('every button that acts goes through the rule', () => {
  it.each(BUTTONS)('%s (%s) takes no press as it appears, then one', async (name, mode, o) => {
    const hits = serve(detail(o()));
    render(panel(mode));
    const b = await screen.findByRole('button', { name });
    fireEvent.click(b);
    await wait(100);
    expect(hits).toEqual([]);
    await settle();
    fireEvent.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(hits.length).toBeGreaterThan(0));
  });

  it('sending: the card\'s button and the dialog\'s take no press as they appear, and the OK names the page that was checked', async () => {
    const hits = serve(detail({ state: 'review', review }));
    render(panel());
    const open = await screen.findByRole('button', { name: 'Submit application…' });
    fireEvent.click(open);
    expect(screen.queryByRole('dialog')).toBeNull();
    await settle();
    fireEvent.click(open);
    const yes = within(await screen.findByRole('dialog')).getByRole('button', { name: 'Submit application' });
    fireEvent.click(yes);
    await wait(100);
    expect(hits).toEqual([]);
    await settle();
    fireEvent.click(yes);
    await waitFor(() => expect(hits).toEqual(['POST /api/apply/runs/1/submit {"page":"seen-1"}']));
  });

  it('two questions: once the first is answered, the next one\'s button is new again', async () => {
    let d = detail({ state: 'waiting', turn: 'question', questions: [q('f1'), q('f2')] });
    const hits = serve(d);
    server.use(http.get('*/api/apply/runs/:id', () => HttpResponse.json(d)));
    render(panel());
    await screen.findAllByRole('button', { name: 'Use this answer' });
    await settle();
    d = detail({ state: 'waiting', turn: 'question', questions: [q('f2')] });
    fireEvent.click(screen.getAllByRole('button', { name: 'Use this answer' })[0]);
    await waitFor(() => expect(screen.queryByText('Question f1')).toBeNull(), { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: 'Use this answer' }));
    await wait(100);
    expect(hits.filter((h) => h.includes('f2'))).toEqual([]);
  });

  it('the next question\'s card takes no tap for 2 s unless the person has been in it', async () => {
    let d = detail({ state: 'waiting', turn: 'question', questions: [q('f1'), q('f2')] });
    const hits = serve(d);
    server.use(http.get('*/api/apply/runs/:id', () => HttpResponse.json(d)));
    render(panel());
    await screen.findAllByRole('button', { name: 'Use this answer' });
    await settle();
    d = detail({ state: 'waiting', turn: 'question', questions: [q('f2')] });
    fireEvent.click(screen.getAllByRole('button', { name: 'Use this answer' })[0]);
    await waitFor(() => expect(screen.queryByText('Question f1')).toBeNull(), { timeout: 3000 });
    await wait(1100);
    fireEvent.click(screen.getByRole('button', { name: 'Use this answer' }), { detail: 1 });
    await wait(100);
    expect(hits.filter((h) => h.includes('f2'))).toEqual([]);
    fireEvent.pointerDown(screen.getByRole('textbox', { name: 'Your answer' }));
    await wait(600);
    fireEvent.click(screen.getByRole('button', { name: 'Use this answer' }), { detail: 1 });
    await waitFor(() => expect(hits.filter((h) => h.includes('f2')).length).toBe(1));
  });

  it.each([
    [/^Remove/, 'DELETE /api/apply/runs/11?action=remove'],
    ['Run next', 'POST /api/apply/runs/11/next'],
    ['Pause queue', 'POST /api/apply/pause {"paused":true}'],
  ] as const)('the list\'s %s takes no press as it appears, then one', async (name, want) => {
    const hits = serve(detail(), { queue: [view(11)] });
    render(<QueryClientProvider client={testQueryClient()}><ApplyingPage onOpenRun={vi.fn()} onOpenJob={vi.fn()} onInbox={vi.fn()} /></QueryClientProvider>);
    const b = await screen.findByRole('button', { name });
    fireEvent.click(b);
    await wait(100);
    expect(hits).toEqual([]);
    await settle();
    fireEvent.click(b);
    await waitFor(() => expect(hits).toEqual([want]));
  });
});

describe('after Stop', () => {
  it('a run you stopped while in control shows the stopped card: no Stop to press again, and only its own Close the form shuts it', async () => {
    serve(detail({ state: 'stopped', reason: 'by-you', control: 'user' }));
    render(panel());
    expect(await screen.findByText('Stopped. Not submitted.')).toBeTruthy();
    expect(screen.getByText('Stopped', { selector: '[data-pill]' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Hand back to the agent' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Start over|Open it and finish/ })).toBeNull();
    // In the card, not in the bar where Stop stood.
    expect(screen.getByRole('button', { name: 'Close the form' }).closest('[data-actions]')).toBeNull();
    expect(screen.getByText(/You have control/, { selector: 'div' })).toBeTruthy();
  });
});

describe('Start over', () => {
  it('opens the new run, the one the server named', async () => {
    Object.assign(TIMES, NONE);
    serve(detail({ state: 'stopped', reason: 'by-you' }));
    const onRun = vi.fn();
    render(panel('side', { onRun }));
    fireEvent.click(await screen.findByRole('button', { name: 'Start over' }));
    await waitFor(() => expect(onRun).toHaveBeenCalledWith(9));
  });

  it('is off while a newer run of the job is queued or going', async () => {
    serve(detail({ state: 'closed', reason: 'crash' }), { queue: [view(9, { jobId: 101 })] });
    render(panel());
    await screen.findByText(/The page stopped responding/);
    await wait(100);
    expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull();
  });
});

describe('a closed page', () => {
  it('is one line with Open post, not an empty box', async () => {
    serve(detail({ state: 'confirm', endedAt: AT }));
    render(panel());
    const link = await screen.findByRole('link', { name: 'Open post' });
    expect(link.getAttribute('href')).toBe('https://jobs.test/1');
    expect(screen.getByText('The page is closed.')).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'Live view of the application page' })).toBeNull();
    // The yes-or-no question has its answers in the card, not in the bar.
    expect(screen.getByRole('button', { name: 'Yes, it was sent' }).closest('[data-actions]')).toBeNull();
  });
});

// Words typed on after an answer box must not send or answer: these buttons carry the mark the shortcuts' 1.5 s goes by.
describe('typed past', () => {
  it.each([
    ['Use this answer', () => ({ state: 'waiting' as const, turn: 'question' as const, questions: [q('f1')] })],
    ['Submit application…', () => ({ state: 'review' as const, review })],
    ['Yes, it was sent', () => ({ state: 'confirm' as const })],
  ])('Enter just after typing does not press %s', async (name, o) => {
    Object.assign(TIMES, NONE);
    const hits = serve(detail(o()));
    render(<QueryClientProvider client={testQueryClient()}><Shortcuts /><textarea aria-label="Box" /><ApplyPanel runId={1} mode="side" onMode={vi.fn()} onClose={vi.fn()} onOpenJob={vi.fn()} onSettings={vi.fn()} /></QueryClientProvider>);
    const b = await screen.findByRole('button', { name });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Box' }), { key: 'a' });
    expect(fireEvent.keyDown(b, { key: 'Enter' })).toBe(false); // prevented: the browser would not click
    expect(hits).toEqual([]);
  });

  it('the dialog\'s two buttons carry it too', async () => {
    Object.assign(TIMES, NONE);
    serve(detail({ state: 'review', review }));
    render(panel());
    fireEvent.click(await screen.findByRole('button', { name: 'Submit application…' }));
    for (const b of within(await screen.findByRole('dialog')).getAllByRole('button')) expect(b.hasAttribute('data-typed-past')).toBe(true);
  });
});
