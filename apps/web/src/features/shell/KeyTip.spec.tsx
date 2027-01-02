import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { localDay, type JobSummary } from '@jh/shared';
import App from '@/app/app';
import { COMPACT } from '@/lib/use-compact';
import { messageBox, toast } from '@/lib/messages';
import { server } from '../../test/setup';
import { detail, job, noLearning, skillsData, testQueryClient } from '../../test/fixtures';
import { DetailSheet } from '../detail/DetailSheet';
import { JobRow, type RowActs } from '../inbox/JobRow';
import { KeyTip } from './KeyTip';
import { MessageBar } from './MessageBar';
import { setShortcuts, Shortcuts } from './Shortcuts';
import { TopBar } from './TopBar';

afterEach(() => { cleanup(); localStorage.clear(); toast.dismiss(); vi.useRealTimers(); });

/** The one tooltip on the screen, as its words: nothing when there is none. */
const shown = () => {
  const t = document.querySelector<HTMLElement>('[role="tooltip"]');
  if (!t) return null;
  const head = t.firstElementChild!;
  return { name: head.querySelector('span')?.textContent ?? null, key: head.querySelector('kbd')?.textContent ?? null, does: t.children[1]?.textContent ?? null };
};

const row = (id: number) => document.querySelector<HTMLElement>(`article[data-job-id="${id}"]`)!;
const rowPass = (id: number) => within(row(id)).getByRole<HTMLElement>('button', { name: /^Pass on/ });
const rowChat = (id: number) => within(row(id)).getByRole<HTMLElement>('button', { name: /^Ask about/ });
/** The open job's bar: its buttons and its Post link, named inside it so the row's own are not found too. */
const toolbar = () => screen.getByRole<HTMLElement>('toolbar', { name: /^Actions for/ });
const bar = (name: string | RegExp) => within(toolbar()).getByRole<HTMLElement>('button', { name });
const barLink = (name: RegExp) => within(toolbar()).getByRole<HTMLElement>('link', { name });
const msg = (name: string | RegExp) => within(document.querySelector<HTMLElement>('[data-message-bar]')!).getByRole<HTMLElement>('button', { name });
/** The chat's own way out: the button the shortcut engine takes an Escape to. */
const chatClose = () => document.querySelector<HTMLElement>('[data-chat] [data-leave-chat]')!;
const box = () => screen.getByRole<HTMLElement>('searchbox', { name: 'Find a job' });
const findIcon = () => screen.getByRole<HTMLElement>('button', { name: 'Find a job' });

/** Rest the mouse on a button and let the wait run out; the clock is fake only where a test asked for it. */
const hover = async (el: HTMLElement, ms = 400) => {
  act(() => { fireEvent.pointerOver(el); });
  await act(async () => { await (vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(ms) : new Promise((r) => setTimeout(r, ms + 20))); });
};
/** Move the mouse off every button: what was showing gets its 0.15 s and goes. */
const off = async (ms = 150) => {
  act(() => { fireEvent.pointerOver(document.body); });
  await act(async () => { await (vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(ms) : new Promise((r) => setTimeout(r, ms + 20))); });
};
/** The keyboard's focus, which shows a tooltip at once: a key has to have been pressed for the focus to be the keyboard's. */
const focus = (el: HTMLElement) => act(() => { fireEvent.keyDown(document.body, { key: 'Tab' }); el.focus(); });
const press = (key: string) => act(() => { fireEvent.keyDown(document.body, { key }); });
/** Escape where a box holds the caret: whether anything else took it is what its own handler would have done. */
const escapeOn = (el: HTMLElement) => {
  // Cancelable, so that whether a handler prevented it is a fact and not an accident of the event.
  const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  act(() => { el.dispatchEvent(e); });
  return e;
};

const acts = (o: Partial<RowActs> = {}): RowActs => ({ open: vi.fn(), chat: vi.fn(), decide: () => undefined, pass: vi.fn(), followDialog: vi.fn(), begin: () => true, end: vi.fn(), ...o });

const answers = () => {
  server.use(
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id)))),
    http.get('*/api/profile', () => HttpResponse.json({ preferences: {}, resumeFile: null, resumeImportedAt: null, version: 1, staleCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, apply: {}, toolCalls: 8 })),
    // An open chat reads its own history: nothing said yet.
    http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false, sources: [], earlier: [] })),
  );
};

/** Two jobs in the list and the first one open beside them, on a wide screen. */
const mount = async (open: JobSummary | null = job(1), rows = [job(1), job(2)]) => {
  answers();
  const qc = testQueryClient();
  const view = render(
    <QueryClientProvider client={qc}>
      <KeyTip />
      <Shortcuts />
      <div>{rows.map((j) => <JobRow key={j.id} job={j} list="decide" acts={acts()} today={localDay()} line={5} selected={j.id === open?.id} notSaved={false} noProfile={false} />)}</div>
      {open && <DetailSheet id={open.id} onClose={vi.fn()} />}
      <MessageBar />
    </QueryClientProvider>,
  );
  if (open) await screen.findByRole('toolbar', { name: /^Actions for/ });
  return view;
};

/** One tooltip and one button, and nothing else of the app: the only harness whose timers are all the component's own. */
const bare = (rows = 1) => {
  const qc = testQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <KeyTip />
      {Array.from({ length: rows }, (_, i) => <button key={i} data-tip="Pass" data-tip-does="Moves this job to Done." data-tip-key="P">Pass</button>)}
    </QueryClientProvider>,
  );
};

/** The whole app: two jobs, the first open beside them, every press answered and recorded. */
const pressed: string[] = [];
const app = async (jobs = [job(1), job(2)], open = false) => {
  pressed.length = 0;
  answers();
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, jobs })),
    http.get('*/api/skills', () => HttpResponse.json(skillsData())),
    http.get('*/api/learning', () => HttpResponse.json(noLearning)),
    http.get('*/api/apply/answers', () => HttpResponse.json([])),
    http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
    http.get('*/api/activity', () => HttpResponse.json({ events: [] })),
    http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false, login: null, profile: null, task: null, view: 'none' } })),
    http.patch('*/api/jobs/:id/status', ({ params }) => { pressed.push(String(params.id)); return HttpResponse.json(detail(Number(params.id))); }),
  );
  const qc = testQueryClient();
  const view = render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
  const rows = await screen.findAllByRole('article');
  // A phone opens no job of its own: the bar exists only once a row has been taken.
  if (open) fireEvent.click(rows[0]);
  await screen.findByRole('toolbar', { name: /^Actions for/ });
  return view;
};

/** The phone layout, for as long as the test holds it. */
const phone = () => {
  const real = window.matchMedia;
  // Both spellings of the phone's query are in the app: the layout's own and the ones that ask about the width.
  window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes('840px') || q === COMPACT, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined })) as never;
  return () => { window.matchMedia = real; };
};

const boxMessage = () => messageBox({ label: 'Add a reason', placeholder: 'Why? (optional)', failed: 'Not saved.', send: async () => () => undefined });

describe('what each button shows', () => {
  it('the find box on a wide screen', async () => {
    await app();
    await hover(box());
    expect(shown()).toEqual({ name: 'Find a job', key: '/', does: 'Jumps to the search box.' });
  });

  it('the find icon on a phone, and the box once it is open', async () => {
    const back = phone();
    try {
      answers();
      const qc = testQueryClient();
      render(<QueryClientProvider client={qc}><KeyTip /><TopBar inboxCount={2} inboxNew={0} filter="" onFilter={vi.fn()} onProfile={vi.fn()} onFinding={vi.fn()} /></QueryClientProvider>);
      // The icon is what the phone draws while the box is closed, and `/` jumps to the box it opens.
      focus(findIcon());
      expect(shown()).toEqual({ name: 'Find a job', key: '/', does: 'Jumps to the search box.' });
    } finally { back(); }
  });

  it('Previous and Next job carry their key and nothing else', async () => {
    // Three jobs and the second one open: with the first open there is no job before it, and that button is held back.
    await app([job(1), job(2), job(3)]);
    fireEvent.click(row(2));
    await screen.findByRole('toolbar', { name: /^Actions for Co2/ });
    focus(screen.getByRole('button', { name: 'Previous job' }));
    expect(shown()).toEqual({ name: 'Previous job', key: 'K', does: null });
    focus(screen.getByRole('button', { name: 'Next job' }));
    expect(shown()).toEqual({ name: 'Next job', key: 'J', does: null });
  });

  it('the bar of the open job, button by button', async () => {
    await app();
    focus(bar('Pass'));
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    focus(barLink(/^Open post/));
    expect(shown()).toEqual({ name: expect.stringMatching(/^Open post/), key: 'O', does: "Opens the job's page in a new tab." });
    focus(bar('I applied'));
    expect(shown()).toEqual({ name: 'I applied', key: 'A', does: 'Moves it to Applied.' });
    focus(bar(/^Ask about Co1/));
    expect(shown()).toEqual({ name: 'Ask about this job', key: 'C', does: 'Opens a chat beside it.' });
    focus(bar(/^More actions/));
    expect(shown()).toEqual({ name: 'More actions', key: null, does: null });
  });

  it('the Snooze split: the clock is the name it has now, the arrow says what it does', async () => {
    await app();
    const clock = bar(/^Snooze for/);
    focus(clock);
    expect(shown()).toEqual({ name: clock.getAttribute('aria-label'), key: null, does: null });
    focus(bar('Choose snooze time'));
    expect(shown()).toEqual({ name: 'Snooze for another time', key: 'S', does: 'Hides it until the time you pick.' });
  });

  it('the row of the open job: Pass and the chat', async () => {
    await app();
    focus(rowPass(1));
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    focus(rowChat(1));
    expect(shown()).toEqual({ name: 'Ask about this job', key: 'C', does: 'Opens a chat beside it.' });
  });

  it('the message: Undo, its x and its text box', async () => {
    await app();
    act(() => toast('Passed on Co1.', { undo: { said: 'Taken back.', failed: 'Not taken back.', run: async () => undefined }, box: boxMessage() }));
    await screen.findByRole('textbox', { name: 'Add a reason' });
    focus(msg('Undo'));
    expect(shown()).toEqual({ name: 'Undo', key: 'Z', does: 'Takes back the last step.' });
    focus(msg('Dismiss message'));
    expect(shown()).toEqual({ name: 'Dismiss message', key: null, does: null });
    await hover(screen.getByRole<HTMLElement>('textbox', { name: 'Add a reason' }));
    expect(shown()).toEqual({ name: 'Add a reason', key: 'R', does: null });
  });

  it('the same button twice in a row shows one tooltip, and shows again after it went', async () => {
    const view = await mount();
    vi.useFakeTimers();
    // The open job is the first row, so its own Pass carries the key.
    await hover(rowPass(1));
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    // The second rest lands on the button that is already showing: nothing is drawn a second time.
    act(() => { fireEvent.pointerOver(rowPass(1)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(1);
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    await off();
    expect(shown()).toBeNull();
    await hover(rowPass(1));
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    view.unmount();
  });

  it('no button of the table holds a key any more, and none of them holds a title', async () => {
    await app();
    act(() => toast('Passed on Co1.', { undo: { said: 'Taken back.', failed: 'No.', run: async () => undefined }, box: boxMessage() }));
    expect([...document.querySelectorAll('button kbd, a kbd')].map((k) => k.textContent)).toEqual([]);
    const tipped = [...document.querySelectorAll('[data-tip]')];
    expect(tipped.length).toBeGreaterThan(5);
    expect(tipped.filter((e) => e.hasAttribute('title')).map((e) => e.getAttribute('aria-label') ?? e.textContent)).toEqual([]);
    // The scan can report a hit: a title put back on one button is the one it names.
    const pass = bar('Pass');
    pass.setAttribute('title', 'Pass');
    const hit = tipped.filter((e) => e.hasAttribute('title'));
    expect(hit).toHaveLength(1);
    expect(hit[0]).toBe(pass);
  });

  it('200 rows add no listeners of their own: one component listens for all of them', () => {
    const spy = vi.spyOn(document, 'addEventListener');
    const one = bare(1);
    const few = spy.mock.calls.length;
    one.unmount();
    spy.mockClear();
    const many = bare(200);
    const all = spy.mock.calls.length;
    many.unmount();
    spy.mockRestore();
    expect(few).toBeGreaterThan(0);
    expect(all).toBe(few);
  });
});

describe('the key and the press agree', () => {
  it('with nothing focused, the open job shows its key and no other job does', async () => {
    await app();
    vi.useFakeTimers();
    await hover(rowPass(1));
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    await off();
    await hover(rowPass(2));
    expect(shown()).toEqual({ name: 'Pass', key: null, does: 'Moves this job to Done.' });
    await off();
    await hover(bar('Pass'));
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
  });

  it('and pressing it then acts on the open job', async () => {
    await app();
    press('p');
    await waitFor(() => expect(pressed).toContain('1'));
    expect(pressed).not.toContain('2');
  });

  it('with the open job’s row focused, that row and the bar both show it, and the press is on that job', async () => {
    await app();
    vi.useFakeTimers();
    focus(row(1));
    await hover(rowPass(1));
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    await off();
    await hover(bar('Pass'));
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    // The press and what it sends are waited for on the real clock: a fake one leaves `waitFor` polling a timer that never runs.
    vi.useRealTimers();
    press('p');
    await waitFor(() => expect(pressed).toContain('1'));
    expect(pressed).not.toContain('2');
  });

  it('with another row focused, that row alone shows it, the bar shows none, and the press is on that row’s job', async () => {
    await app();
    vi.useFakeTimers();
    focus(row(2));
    await hover(rowPass(2));
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    await off();
    await hover(bar('Pass'));
    expect(shown()).toEqual({ name: 'Pass', key: null, does: 'Moves this job to Done.' });
    await off();
    await hover(bar('I applied'));
    expect(shown()).toEqual({ name: 'I applied', key: null, does: 'Moves it to Applied.' });
    vi.useRealTimers();
    press('p');
    await waitFor(() => expect(pressed).toContain('2'));
    expect(pressed).not.toContain('1');
  });
});

describe('with the shortcuts off', () => {
  it('a button with a visible word shows nothing, and an icon button its name and what it does', async () => {
    const view = await mount();
    setShortcuts(false);
    // The bar's Pass carries the word "Pass"; the row's is an icon with a name only a screen reader reads.
    await hover(bar('Pass'));
    expect(shown()).toBeNull();
    await hover(rowPass(1));
    expect(shown()).toEqual({ name: 'Pass', key: null, does: 'Moves this job to Done.' });
    setShortcuts(true);
    view.unmount();
  });
});

describe('a chat takes the letters', () => {
  it('no key shows while its chat is open, and shows again once it is closed', async () => {
    await app();
    // The chat is opened and closed on the real clock (its own read waits on the network); the rests are on the fake one.
    fireEvent.click(bar(/^Ask about Co1/));
    await waitFor(() => expect(document.querySelector('[data-chat]')).toBeTruthy());
    vi.useFakeTimers();
    await hover(bar('Pass'));
    expect(shown()).toEqual({ name: 'Pass', key: null, does: 'Moves this job to Done.' });
    vi.useRealTimers();
    fireEvent.click(chatClose());
    await waitFor(() => expect(document.querySelector('[data-chat]')).toBeNull());
    // The mouse is off the button now: a tooltip stays what it was while the pointer rests on it, so the next rest is a new one.
    await off();
    vi.useFakeTimers();
    await hover(bar('Pass'));
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
  });
});

describe('the phone layout', () => {
  it('Previous and Next job show no key, and the rest still do', async () => {
    const back = phone();
    try {
      // The second of three open: Previous is one it can act on, so its key would show were the phone layout not a phone's.
      await app([job(1), job(2), job(3)], true);
      fireEvent.click(row(2));
      await screen.findByRole('toolbar', { name: /^Actions for Co2/ });
      vi.useFakeTimers();
      focus(screen.getByRole('button', { name: 'Previous job' }));
      expect(shown()).toEqual({ name: 'Previous job', key: null, does: null });
      await hover(bar('Pass'));
      expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    } finally { back(); }
  });
});

describe('a touch', () => {
  it('never shows for one, and does for a mouse', async () => {
    const view = await mount();
    vi.useFakeTimers();
    act(() => { fireEvent.pointerOver(rowPass(1), { pointerType: 'touch' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(shown()).toBeNull();
    act(() => { fireEvent.pointerOver(rowPass(1), { pointerType: 'mouse' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    view.unmount();
  });
});

describe('the wait, the leaving and the ways out', () => {
  it('waits 0.4 s under the mouse, and not a moment less', async () => {
    const view = await mount();
    vi.useFakeTimers();
    act(() => { fireEvent.pointerOver(rowPass(1)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(shown()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    view.unmount();
  });

  it('shows at once when the one before it closed less than 0.3 s ago', async () => {
    const view = await mount();
    vi.useFakeTimers();
    await hover(rowPass(1));
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    await off();
    expect(shown()).toBeNull();
    // The second row's job is not the one on screen: the same button, no key.
    await hover(rowPass(2), 0);
    expect(shown()).toEqual({ name: 'Pass', key: null, does: 'Moves this job to Done.' });
    view.unmount();
  });

  it('and waits again when the gap was longer than that', async () => {
    const view = await mount();
    vi.useFakeTimers();
    await hover(rowPass(1));
    await off(1000);
    act(() => { fireEvent.pointerOver(rowPass(2)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(shown()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(shown()).toEqual({ name: 'Pass', key: null, does: 'Moves this job to Done.' });
    view.unmount();
  });

  it('leaving before the wait ran shows nothing at all', async () => {
    const view = await mount();
    vi.useFakeTimers();
    act(() => { fireEvent.pointerOver(rowPass(1)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    act(() => { fireEvent.pointerOver(document.body); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(shown()).toBeNull();
    view.unmount();
  });

  it('stays while the mouse is on it, and on the tooltip', async () => {
    const view = await mount();
    vi.useFakeTimers();
    await hover(rowPass(1));
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    act(() => { fireEvent.pointerOver(document.querySelector('[role="tooltip"]')!); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
    view.unmount();
  });

  it('goes on a press, on a scroll, and when its button goes', async () => {
    const view = await mount();
    vi.useFakeTimers();
    await hover(rowPass(1));
    act(() => { fireEvent.pointerDown(rowPass(1), { bubbles: true }); });
    expect(shown()).toBeNull();
    await hover(rowPass(1));
    act(() => { fireEvent.scroll(document.querySelector('[data-job-scroll]')!); });
    expect(shown()).toBeNull();
    await hover(rowPass(1));
    act(() => { rowPass(1).remove(); });
    await act(async () => { await Promise.resolve(); });
    expect(shown()).toBeNull();
    view.unmount();
  });

  it('goes when its button’s menu is opened by the key, with the mouse still on it', async () => {
    await mount();
    act(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    const arrow = bar('Choose snooze time');
    await hover(arrow);
    expect(shown()?.name).toBe('Snooze for another time');
    press('s');
    await waitFor(() => expect(arrow.getAttribute('aria-expanded')).toBe('true'));
    await waitFor(() => expect(shown()).toBeNull());
  });

  it('a press closes it until the mouse has left the button: moving over its own icon brings nothing back', async () => {
    await mount();
    const pass = bar('Pass');
    await hover(pass);
    expect(shown()?.name).toBe('Pass');
    act(() => { fireEvent.pointerDown(pass); });
    expect(shown()).toBeNull();
    act(() => { fireEvent.pointerOver(pass.querySelector('svg')!, { relatedTarget: pass }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
    expect(shown()).toBeNull();
    await off();
    await hover(pass);
    expect(shown()?.name).toBe('Pass');
  });

  it('shows nothing while that button’s own menu is open', async () => {
    const view = await mount();
    const more = bar(/^More actions/);
    fireEvent.pointerDown(more, { bubbles: true, button: 0 });
    fireEvent.click(more);
    await screen.findByRole('menu');
    expect(more.getAttribute('aria-expanded')).toBe('true');
    await hover(more);
    expect(shown()).toBeNull();
    view.unmount();
  });

  it('shows a disabled button’s name, and no key', async () => {
    await app();
    // The first job is the first row: there is no job before it, and the repo holds a button back with aria-disabled.
    const prev = screen.getByRole('button', { name: 'Previous job' });
    expect(prev.getAttribute('aria-disabled')).toBe('true');
    expect(prev.getAttribute('tabindex')).toBe('-1');
    focus(prev);
    expect(shown()).toEqual({ name: 'Previous job', key: null, does: null });
  });
});

describe('Escape', () => {
  it('closes the tooltip only: a layer that opened after it never hears that Escape', async () => {
    const view = await mount();
    vi.useFakeTimers();
    // What a dialog, a menu or the chat registers when it opens: after the tooltip's own listener, so it would hear a second Escape.
    const late = vi.fn();
    document.addEventListener('keydown', late, true);
    try {
      await hover(rowPass(1));
      expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
      press('Escape');
      expect(shown()).toBeNull();
      expect(late).not.toHaveBeenCalled();
      // The next rest after that Escape still shows: nothing was left holding the tooltip shut.
      await hover(rowPass(1));
      expect(shown()).toEqual({ name: 'Pass', key: 'P', does: 'Moves this job to Done.' });
      press('Escape');
      expect(shown()).toBeNull();
      expect(late).not.toHaveBeenCalled();
      // With nothing showing it is nobody's here: the layer that opened after it hears that Escape.
      press('Escape');
      expect(late).toHaveBeenCalledTimes(1);
    } finally { document.removeEventListener('keydown', late, true); }
    view.unmount();
  });

  it('does nothing else when no tooltip is showing: the chat still closes on it', async () => {
    await app();
    fireEvent.click(bar(/^Ask about Co1/));
    await waitFor(() => expect(document.querySelector('[data-chat]')).toBeTruthy());
    press('Escape');
    await waitFor(() => expect(document.querySelector('[data-chat]')).toBeNull());
  });

  it('and the message box keeps its own hands off that Escape while the tooltip took it', async () => {
    await app();
    act(() => toast('Passed on Co1.', { box: boxMessage() }));
    const field = await screen.findByRole('textbox', { name: 'Add a reason' });
    // A box's own focus draws nothing (it keeps its caret); the mouse's rest on it draws its name and its key.
    await hover(field);
    expect(shown()).toEqual({ name: 'Add a reason', key: 'R', does: null });
    const taken = escapeOn(field);
    expect(shown()).toBeNull();
    expect(taken.defaultPrevented).toBe(false);
    expect(document.querySelector('[data-message-bar]')).toBeTruthy();
    // The other arm: with no tooltip showing, that same Escape is the box's own, and it prevents the default.
    const own = escapeOn(field);
    expect(own.defaultPrevented).toBe(true);
  });
});

describe('nothing of the page is left running', () => {
  it('a wait that was still out is cleared when the page is left', async () => {
    const view = bare();
    vi.useFakeTimers();
    act(() => { fireEvent.pointerOver(screen.getAllByRole('button', { name: 'Pass' })[0]); });
    expect(vi.getTimerCount()).toBe(1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(shown()).toBeNull();
  });

  it('and so is the closing delay', async () => {
    const view = bare();
    vi.useFakeTimers();
    await hover(screen.getAllByRole('button', { name: 'Pass' })[0]);
    expect(shown()).toEqual({ name: 'Pass', key: null, does: 'Moves this job to Done.' });
    act(() => { fireEvent.pointerOver(document.body); });
    expect(vi.getTimerCount()).toBe(1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(shown()).toBeNull();
  });
});