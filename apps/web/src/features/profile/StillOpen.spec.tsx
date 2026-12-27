import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import type { PostCheckData } from '@jh/shared';
import { toast } from '@/lib/messages';
import { clock, shortDate } from '@/lib/format';
import { server } from '../../test/setup';
import { testQueryClient } from '../../test/fixtures';
import { ScoringPage } from './ProfilePage';
import { SettingsPage } from './SettingsPage';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const LABEL = 'Filter out jobs whose post has closed';
const base = { preferences: {}, resumeFile: 'cv.pdf', version: 1, staleCount: 0, unscoredCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, apply: {} };
// A fixed noon, local time: "today" and "2 days ago" are the same whenever and wherever this runs.
const NOW = new Date(2026, 11, 20, 12);
vi.setSystemTime(NOW);
const now = NOW.toISOString();
const last = (o: object = {}) => ({ at: now, checked: 9, closed: 2, failed: false, ...o });
const data = (o: Partial<PostCheckData> = {}): PostCheckData => ({ last: last(), running: null, blocked: [], eligible: 9, ...o });
const running = { n: 3, of: 9, minutesLeft: 6 };

/** A server that keeps the setting and answers the check's state from `check` (change it, then `poll`). */
function world(o: { every?: number | null; check?: PostCheckData | number; unchecked?: number; patch?: () => Response | undefined; run?: () => Response | Promise<Response> } = {}) {
  const w = { every: o.every === undefined ? 24 : o.every, check: o.check ?? data(), patches: [] as unknown[], runs: 0, gets: 0, jobs: 0 };
  server.use(
    http.get('*/api/profile', () => HttpResponse.json({ ...base, closedEveryHours: w.every })),
    http.get('*/api/jobs', () => { w.jobs++; return HttpResponse.json({ jobs: [], noProfile: false, linkedinUnchecked: o.unchecked }); }),
    http.get('*/api/post-check', () => { w.gets++; return typeof w.check === 'number' ? HttpResponse.json({ message: 'Not Found' }, { status: w.check }) : HttpResponse.json(w.check); }),
    http.patch('*/api/profile', async ({ request }) => {
      const b = (await request.json()) as { closedEveryHours: number | null };
      w.patches.push(b);
      const bad = o.patch?.();
      if (bad) return bad;
      const was = w.every;
      w.every = b.closedEveryHours;
      return HttpResponse.json({ ...base, closedEveryHours: w.every, replaced: { closedEveryHours: was } });
    }),
    http.post('*/api/post-check/run', () => { w.runs++; return o.run?.() ?? new HttpResponse(null, { status: 202 }); }),
  );
  return w;
}

async function open(onSignIn?: () => void) {
  const qc = testQueryClient();
  render(<StrictMode><QueryClientProvider client={qc}><ScoringPage onSignIn={onSignIn} /></QueryClientProvider></StrictMode>);
  await screen.findByRole('switch', { name: 'Filter out low scores' });
  return qc;
}
const select = () => screen.getByLabelText(LABEL) as HTMLSelectElement;
const row = () => select().closest('[data-still-open]') as HTMLElement;
const checkNow = () => within(row()).queryByRole('button', { name: /Check/ });
const spoken = () => row().querySelector('p.sr-only')!.textContent;
const alerts = () => within(row()).queryAllByRole('alert').map((a) => a.textContent);
const choose = (v: string) => fireEvent.change(select(), { target: { value: v } });
const settle = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const poll = (qc: ReturnType<typeof testQueryClient>) => act(() => qc.invalidateQueries({ queryKey: ['post-check'] }));
const status = (text: string) => waitFor(() => expect(row().querySelector('[data-status]')?.textContent).toBe(text));
const at = `today at ${clock(now)}`;

beforeEach(() => { vi.setSystemTime(NOW); vi.mocked(toast).mockClear(); vi.mocked(toast.error).mockClear(); });

describe('the setting', () => {
  it('is the section\'s first row: label, hint, status, Check now and the five choices', async () => {
    world();
    await open();
    await status(`Last check ${at}: 2 closed.`);
    expect(row().closest('section')!.id).toBe('auto-dismiss');
    expect(row().parentElement!.firstElementChild).toBe(row());
    expect(within(row()).getByText('They move to Filtered in your Inbox, with the reason.')).toBeTruthy();
    expect([...select().options].map((o) => o.text)).toEqual(['Every 12 hours', 'Every day', 'Every 3 days', 'Every week', 'Off']);
    expect(select().value).toBe('24');
    expect(checkNow()!.textContent).toBe('Check now');
    expect(checkNow()!.getAttribute('aria-disabled')).toBeNull();
    expect(alerts()).toEqual([]);
    expect(spoken()).toBe('');
    const described = select().getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!.textContent).join(' ');
    expect(described).toContain(`Last check ${at}: 2 closed.`);
  });

  it('an API without the field: no row, and the new endpoint is not asked', async () => {
    const w = world();
    server.use(http.get('*/api/profile', () => HttpResponse.json(base)));
    await open();
    await settle(50);
    expect(screen.queryByLabelText(LABEL)).toBeNull();
    expect(w.gets).toBe(0);
  });

  it('an API without the endpoint: the choice stays, with no status and no Check now', async () => {
    const w = world({ check: 404 });
    await open();
    await waitFor(() => expect(w.gets).toBeGreaterThan(0));
    await settle(50);
    expect(select().value).toBe('24');
    expect(checkNow()).toBeNull();
    expect(row().querySelector('[data-status]')).toBeNull();
  });

  it.each([
    ['none closed', data({ last: last({ closed: 0 }) }), `Last check ${at}: none closed.`],
    ['none checked', data({ last: last({ closed: 0, checked: 0 }) }), `Last check ${at}: none checked.`],
    ['nothing to check', data({ eligible: 0 }), 'Nothing in To decide to check.'],
    ['another day', data({ last: last({ at: '2026-01-05T10:00:00Z' }) }), `Last check ${shortDate('2026-01-05T10:00:00Z')} at ${clock('2026-01-05T10:00:00Z')}: 2 closed.`],
    ['checking', data({ running }), 'Checking 3 of 9, about 6 minutes left.'],
    ['one minute left', data({ running: { n: 9, of: 9, minutesLeft: 1 } }), 'Checking 9 of 9, about 1 minute left.'],
    ['a round with nothing it can read', data({ running: { n: 0, of: 0, minutesLeft: 1 } }), `Last check ${at}: 2 closed.`],
  ])('status: %s', async (_name, check, text) => {
    world({ check });
    await open();
    await status(text);
    expect(alerts()).toEqual([]);
  });

  it('never checked, with jobs to check: no status line', async () => {
    world({ check: data({ last: null }) });
    await open();
    await waitFor(() => expect(checkNow()).not.toBeNull());
    expect(row().querySelector('[data-status]')).toBeNull();
  });

  it('a failed check: in the status and as an error', async () => {
    world({ check: data({ last: last({ failed: true }) }) });
    await open();
    await status(`Last check ${at}: failed.`);
    expect(alerts()).toEqual(["Couldn't check the posts. Nothing was moved."]);
  });

  it('checking over an old failure: progress, no error', async () => {
    world({ check: data({ last: last({ failed: true }), running }) });
    await open();
    await status('Checking 3 of 9, about 6 minutes left.');
    expect(alerts()).toEqual([]);
    expect(checkNow()!.textContent).toBe('Checking…');
    expect(checkNow()!.getAttribute('aria-disabled')).toBe('true');
    expect(checkNow()!.hasAttribute('disabled')).toBe(false);
  });

  it('nothing to check: Check now waits, and a press sends nothing', async () => {
    const w = world({ check: data({ eligible: 0 }) });
    await open();
    await status('Nothing in To decide to check.');
    expect(checkNow()!.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(checkNow()!);
    await settle(30);
    expect(w.runs).toBe(0);
  });

  it('signed out of LinkedIn and blocked sites: a warning with Sign in, and one note a site', async () => {
    const signIn = vi.fn();
    world({ unchecked: 9, check: data({ blocked: [{ site: 'Dice', n: 2 }, { site: 'LinkedIn', n: 1 }] }) });
    await open(signIn);
    await waitFor(() => expect(alerts()).toEqual(['LinkedIn is signed out: 9 not checked. Sign in']));
    expect(within(row()).getByText('Dice blocked the check: 2 not checked.')).toBeTruthy();
    expect(within(row()).getByText('LinkedIn blocked the check: 1 not checked.')).toBeTruthy();
    fireEvent.click(within(row()).getByRole('button', { name: 'Sign in' }));
    expect(signIn).toHaveBeenCalledTimes(1);
  });

  it('off after a failed check: no error line', async () => {
    world({ every: null, check: data({ last: last({ failed: true }) }) });
    await open();
    await waitFor(() => expect(row().querySelector('[data-status]')).not.toBeNull());
    await settle(50);
    expect(alerts()).toEqual([]);
  });

  it('off: says so, with no Check now and none of the check\'s notes', async () => {
    world({ every: null, unchecked: 9, check: data({ last: last({ failed: true }), blocked: [{ site: 'Dice', n: 2 }], running }) });
    await open();
    await status('Off. Closed posts stay in To decide.');
    await settle(50);
    expect(select().value).toBe('off');
    expect(checkNow()).toBeNull();
    expect(alerts()).toEqual([]);
    expect(within(row()).queryByText(/blocked/)).toBeNull();
  });
});

describe('saving the choice', () => {
  it('arrowing through choices saves once, after the last; Undo puts back the first value', async () => {
    const w = world();
    await open();
    await status(`Last check ${at}: 2 closed.`);
    select().focus();
    for (const v of ['72', '168', 'off']) choose(v);
    expect(select().value).toBe('off');
    await status('Off. Closed posts stay in To decide.');
    await waitFor(() => expect(w.patches).toEqual([{ closedEveryHours: null }]));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(`Saved: ${LABEL}`, expect.objectContaining({ undo: expect.anything() })));
    expect(document.activeElement).toBe(select());
    await settle(400);
    expect(w.patches).toHaveLength(1);
    const { undo } = vi.mocked(toast).mock.calls.find((c) => c[0] === `Saved: ${LABEL}`)![1] as unknown as { undo: { run: () => Promise<unknown> } };
    await act(async () => { await undo.run(); });
    expect(w.patches[1]).toEqual({ closedEveryHours: 24, expect: { closedEveryHours: null } });
    expect(toast).toHaveBeenCalledWith(`Changed back: ${LABEL}`);
    await waitFor(() => expect(select().value).toBe('24'));
  });

  it('turning it on keeps its Undo too, and numbers go as numbers', async () => {
    const w = world({ every: null });
    await open();
    choose('12');
    await waitFor(() => expect(w.patches).toEqual([{ closedEveryHours: 12 }]));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(`Saved: ${LABEL}`, expect.objectContaining({ undo: expect.anything() })));
  });

  it('back to the saved value before it was sent: nothing is sent or said', async () => {
    const w = world();
    await open();
    choose('72');
    choose('24');
    await settle(450);
    expect(w.patches).toEqual([]);
    expect(toast).not.toHaveBeenCalled();
    expect(select().value).toBe('24');
  });

  it('back to the old value while the new one is out: that is sent too', async () => {
    let release = () => undefined as void;
    const w = world();
    await open();
    server.use(http.patch('*/api/profile', async ({ request }) => {
      const b = (await request.json()) as { closedEveryHours: number };
      w.patches.push(b);
      if (w.patches.length === 1) await new Promise<void>((r) => (release = r));
      return HttpResponse.json({ ...base, closedEveryHours: b.closedEveryHours, replaced: { closedEveryHours: 24 } });
    }));
    choose('72');
    await waitFor(() => expect(w.patches).toHaveLength(1));
    choose('24');
    await settle(400);
    release();
    await waitFor(() => expect(w.patches).toEqual([{ closedEveryHours: 72 }, { closedEveryHours: 24 }]));
  });

  /** The first write is held until `release`; the value is kept, as the server keeps it. */
  function slowFirst(w: ReturnType<typeof world>) {
    const held = { release: () => undefined as void };
    server.use(http.patch('*/api/profile', async ({ request }) => {
      const b = (await request.json()) as { closedEveryHours: number };
      w.patches.push(b);
      if (w.patches.length === 1) await new Promise<void>((r) => (held.release = r));
      const was = w.every;
      w.every = b.closedEveryHours;
      return HttpResponse.json({ ...base, closedEveryHours: w.every, replaced: { closedEveryHours: was } });
    }));
    return held;
  }
  const messages = () => vi.mocked(toast).mock.calls.filter((c) => c[0] === `Saved: ${LABEL}`) as unknown as [string, { undo?: { run: () => Promise<unknown> } }][];

  it('two choices, the first still out: one Undo, back to what stood before both', async () => {
    const w = world();
    await open();
    const held = slowFirst(w);
    choose('72');
    await waitFor(() => expect(w.patches).toHaveLength(1));
    choose('168');
    await settle(400);
    held.release();
    await waitFor(() => expect(w.patches).toHaveLength(2));
    await settle(100);
    expect(messages()).toHaveLength(1);
    await act(async () => { await messages()[0][1].undo!.run(); });
    expect(w.patches[2]).toEqual({ closedEveryHours: 24, expect: { closedEveryHours: 168 } });
    expect(w.every).toBe(24);
    // The next run starts from its own value.
    await waitFor(() => expect(select().value).toBe('24'));
    choose('12');
    await waitFor(() => expect(messages()).toHaveLength(2));
    await act(async () => { await messages()[1][1].undo!.run(); });
    expect(w.patches[4]).toEqual({ closedEveryHours: 24, expect: { closedEveryHours: 12 } });
  });

  it('a later choice taken back before it was sent still leaves the Undo of what was saved', async () => {
    const w = world();
    await open();
    const held = slowFirst(w);
    choose('72');
    await waitFor(() => expect(w.patches).toHaveLength(1));
    choose('168');
    held.release();
    await settle(50); // saved, and the second still waits
    choose('72');
    await waitFor(() => expect(messages()).toHaveLength(1));
    expect(w.patches).toHaveLength(1);
    await act(async () => { await messages()[0][1].undo!.run(); });
    expect(w.patches[1]).toEqual({ closedEveryHours: 24, expect: { closedEveryHours: 72 } });
    // That run is over: the next one's Undo goes back to its own start.
    await waitFor(() => expect(select().value).toBe('24'));
    choose('12');
    await waitFor(() => expect(messages()).toHaveLength(2));
  });

  it('a run taken back before its second send ends there', async () => {
    const w = world();
    await open();
    const held = slowFirst(w);
    choose('72');
    await waitFor(() => expect(w.patches).toHaveLength(1));
    choose('168');
    held.release();
    await settle(50);
    choose('72');
    await waitFor(() => expect(messages()).toHaveLength(1));
    choose('12');
    await waitFor(() => expect(messages()).toHaveLength(2));
    await act(async () => { await messages()[1][1].undo!.run(); });
    expect(w.patches[2]).toEqual({ closedEveryHours: 72, expect: { closedEveryHours: 12 } });
  });

  it('a run that ends where it began says Saved, with nothing to undo', async () => {
    const w = world();
    await open();
    const held = slowFirst(w);
    choose('72');
    await waitFor(() => expect(w.patches).toHaveLength(1));
    choose('24');
    await settle(400);
    held.release();
    await waitFor(() => expect(messages()).toHaveLength(1));
    expect(messages()[0][1].undo).toBeUndefined();
  });

  it('a run whose last save is refused leaves nothing behind for the next', async () => {
    const w = world();
    await open();
    let n = 0;
    server.use(http.patch('*/api/profile', async ({ request }) => {
      const b = (await request.json()) as { closedEveryHours: number };
      w.patches.push(b);
      await new Promise((r) => setTimeout(r, 450));
      if (++n === 2) return HttpResponse.json({ message: 'Bad value.' }, { status: 400 });
      const was = w.every;
      w.every = b.closedEveryHours;
      return HttpResponse.json({ ...base, closedEveryHours: w.every, replaced: { closedEveryHours: was } });
    }));
    choose('72');
    await waitFor(() => expect(w.patches).toHaveLength(1));
    choose('168');
    await waitFor(() => expect(alerts()).toEqual(["Couldn't save. Your change was undone."]), { timeout: 3000 });
    choose('12');
    await waitFor(() => expect(messages()).toHaveLength(1), { timeout: 3000 });
    await act(async () => { await messages()[0][1].undo!.run(); });
    expect(w.patches[3]).toEqual({ closedEveryHours: 72, expect: { closedEveryHours: 12 } });
  });

  it('a refused Undo is said by its message alone, not as a lost save', async () => {
    const w = world();
    await open();
    choose('72');
    await waitFor(() => expect(messages()).toHaveLength(1));
    server.use(http.patch('*/api/profile', () => HttpResponse.json({ message: 'Changed.' }, { status: 409 })));
    await act(async () => { await messages()[0][1].undo!.run().catch(() => undefined); });
    await settle(50);
    expect(alerts()).toEqual([]);
    expect(select().getAttribute('aria-describedby')).not.toContain('post-check-m');
    expect(w.patches).toHaveLength(1);
  });

  it('choosing the value on show while its Undo is out is sent', async () => {
    const w = world();
    await open();
    choose('72');
    await waitFor(() => expect(messages()).toHaveLength(1));
    const held = slowFirst(w);
    w.patches.length = 0;
    let out!: Promise<unknown>;
    act(() => { out = messages()[0][1].undo!.run(); });
    await waitFor(() => expect(w.patches).toHaveLength(1));
    choose('72');
    await settle(400);
    held.release();
    await act(async () => { await out; });
    await waitFor(() => expect(w.patches).toEqual([{ closedEveryHours: 24, expect: { closedEveryHours: 72 } }, { closedEveryHours: 72 }]));
  });

  it('a refused save goes back by itself and says so; choosing again and back clears the line', async () => {
    const w = world({ patch: () => HttpResponse.json({ message: 'Bad value.' }, { status: 400 }) });
    await open();
    select().focus();
    choose('off');
    await waitFor(() => expect(alerts()).toEqual(["Couldn't save. Your change was undone."]));
    expect(select().value).toBe('24');
    expect(select().getAttribute('aria-describedby')).toContain('post-check-m');
    expect(document.activeElement).toBe(select());
    expect(toast).not.toHaveBeenCalled();
    choose('72');
    choose('24');
    await settle(450);
    expect(w.patches).toHaveLength(1);
    expect(alerts()).toEqual([]);
  });

  it('a refused save after leaving the page is said in a message', async () => {
    world({ patch: () => HttpResponse.json({ message: 'Bad value.' }, { status: 400 }) });
    await open();
    choose('off');
    cleanup();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't save how often posts are checked. Your change was undone.", expect.anything()));
    await settle(50);
  });
});

describe('Check now', () => {
  it('starts a round, waits without losing focus, and says start and result once', async () => {
    const w = world({ run: () => { w.check = data({ last: last(), running: { n: 1, of: 9, minutesLeft: 8 } }); return new HttpResponse(null, { status: 202 }); } });
    const qc = await open();
    await waitFor(() => expect(checkNow()).not.toBeNull());
    checkNow()!.focus();
    fireEvent.click(checkNow()!);
    await waitFor(() => expect(checkNow()!.textContent).toBe('Checking…'));
    await waitFor(() => expect(spoken()).toBe('Checking 9 jobs.'));
    expect(document.activeElement).toBe(checkNow());
    fireEvent.click(checkNow()!);
    await settle(30);
    expect(w.runs).toBe(1);
    const jobs = w.jobs;
    const said = row().querySelector('p.sr-only')!.firstElementChild;
    w.check = data({ last: last({ at: new Date(Date.now() + 1000).toISOString() }), running });
    await poll(qc);
    await status('Checking 3 of 9, about 6 minutes left.');
    expect(row().querySelector('p.sr-only')!.firstElementChild).toBe(said);
    expect(w.jobs).toBe(jobs);
    w.check = data({ last: last({ at: new Date(Date.now() + 2000).toISOString(), closed: 1 }) });
    await poll(qc);
    await waitFor(() => expect(spoken()).toBe('Check done: 1 post closed.'));
    await waitFor(() => expect(w.jobs).toBe(jobs + 1));
    const done = row().querySelector('p.sr-only')!.firstElementChild;
    await poll(qc);
    await settle(30);
    expect(row().querySelector('p.sr-only')!.firstElementChild).toBe(done);
    expect(w.jobs).toBe(jobs + 1);
  });

  it.each([
    [{ closed: 0 }, 'Check done: none closed.'],
    [{ closed: 0, checked: 0 }, 'Check done: none checked.'],
    [{ closed: 3 }, 'Check done: 3 posts closed.'],
    [{ failed: true }, ''],
  ])('a round that ended between two reads (%o): "%s", and the jobs are read again', async (o, text) => {
    const w = world({ check: data({ last: null }) });
    const qc = await open();
    await waitFor(() => expect(checkNow()).not.toBeNull());
    const jobs = w.jobs;
    w.check = data({ last: last(o) });
    await poll(qc);
    await waitFor(() => expect(w.jobs).toBe(jobs + 1));
    expect(spoken()).toBe(text);
  });

  it('turned off mid round: no result is spoken', async () => {
    const w = world({ check: data({ running }) });
    const qc = await open();
    await status('Checking 3 of 9, about 6 minutes left.');
    choose('off');
    await waitFor(() => expect(w.patches).toHaveLength(1));
    w.check = data({ last: last({ at: new Date(Date.now() + 1000).toISOString() }) });
    await poll(qc);
    await settle(50);
    expect(spoken()).toBe('');
  });

  it.each([
    ['while off', null, running],
    ['with nothing it can read', 24, { n: 0, of: 0, minutesLeft: 1 }],
  ])('a round seen starting %s says nothing', async (_name, every, round) => {
    const w = world({ every });
    const qc = await open();
    await waitFor(() => expect(row().querySelector('[data-status]')).not.toBeNull());
    await settle(30);
    w.check = data({ running: round });
    await poll(qc);
    await settle(50);
    expect(spoken()).toBe('');
  });

  it('what the round wrote while it ran still counts when it ends', async () => {
    const w = world();
    const qc = await open();
    await status(`Last check ${at}: 2 closed.`);
    const written = last({ at: new Date(Date.now() + 1000).toISOString(), closed: 1 });
    w.check = data({ last: written, running });
    await poll(qc);
    await status('Checking 3 of 9, about 6 minutes left.');
    w.check = data({ last: written });
    await poll(qc);
    await waitFor(() => expect(spoken()).toBe('Check done: 1 post closed.'));
  });

  it('a new answer about the same check says nothing and reads no jobs', async () => {
    const w = world();
    const qc = await open();
    await status(`Last check ${at}: 2 closed.`);
    const jobs = w.jobs;
    w.check = data({ eligible: 0 });
    await poll(qc);
    await status('Nothing in To decide to check.');
    await settle(50);
    expect(spoken()).toBe('');
    expect(w.jobs).toBe(jobs);
  });

  it('a second press while the start is out sends nothing', async () => {
    let release = () => undefined as void;
    const w = world({ run: async () => { await new Promise<void>((r) => (release = r)); return new HttpResponse(null, { status: 202 }); } });
    await open();
    await waitFor(() => expect(checkNow()).not.toBeNull());
    fireEvent.click(checkNow()!);
    await waitFor(() => expect(checkNow()!.getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(checkNow()!);
    await settle(30);
    expect(w.runs).toBe(1);
    release();
    await settle(50);
  });

  it('waits while a choice is still being saved', async () => {
    const w = world();
    await open();
    await waitFor(() => expect(checkNow()).not.toBeNull());
    choose('72');
    expect(checkNow()!.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(checkNow()!);
    await settle(400);
    expect(w.runs).toBe(0);
    expect(checkNow()!.getAttribute('aria-disabled')).toBeNull();
  });

  it.each([
    ['no job', () => HttpResponse.json({ started: 0 }, { status: 202 }), ['Nothing to check again yet.']],
    ['some jobs', () => HttpResponse.json({ started: 3 }, { status: 202 }), []],
    ['an answer without the count', () => new HttpResponse(null, { status: 202 }), []],
    ['an answer with other fields only', () => HttpResponse.json({}, { status: 202 }), []],
  ])('a start on %s', async (_name, run, said) => {
    const w = world({ run });
    await open();
    await waitFor(() => expect(checkNow()).not.toBeNull());
    fireEvent.click(checkNow()!);
    await waitFor(() => expect(w.runs).toBe(1));
    await settle(80);
    expect(vi.mocked(toast).mock.calls.map((c) => c[0])).toEqual(said);
  });

  it('a refused start says why, at once', async () => {
    world({ run: () => HttpResponse.json({ message: 'A check is already running.' }, { status: 409 }) });
    await open();
    await waitFor(() => expect(checkNow()).not.toBeNull());
    fireEvent.click(checkNow()!);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('A check is already running.'));
  });

  it('asks every 2 seconds while a round runs, else every minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const w = world({ check: data({ running }) });
      await open();
      await status('Checking 3 of 9, about 6 minutes left.');
      let n = w.gets;
      await act(() => vi.advanceTimersByTimeAsync(2100));
      // At least one: on a loaded machine the clock also moves by itself.
      expect(w.gets).toBeGreaterThan(n);
      w.check = data();
      await act(() => vi.advanceTimersByTimeAsync(2100));
      await status(`Last check ${at}: 2 closed.`);
      n = w.gets;
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(w.gets).toBe(n);
      await act(() => vi.advanceTimersByTimeAsync(31_000));
      expect(w.gets).toBe(n + 1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a double press that moves to another Settings page', () => {
  const page = (o: { pressed?: boolean; bySignIn?: boolean } = {}) => {
    world({ unchecked: 1 });
    server.use(
      http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false } })),
      http.get('*/api/extension', () => HttpResponse.json({})),
    );
    if (o.pressed) fireEvent.pointerDown(document.body, { clientX: 500, clientY: 500 });
    render(<QueryClientProvider client={testQueryClient()}><SettingsPage bySignIn={o.bySignIn} /></QueryClientProvider>);
    return screen.getByRole('button', { name: /^Scoring/ });
  };
  const current = () => screen.getByRole('navigation', { name: 'Settings pages' }).querySelector('[aria-current="page"]')!.getAttribute('data-page');
  const later = () => settle(1600);

  it('opened by a press on "Sign in", the list takes no pointer press at first; a key press, and a later one, are taken', async () => {
    await later(); // no earlier test's press is near
    const scoring = page({ pressed: true, bySignIn: true });
    fireEvent.click(scoring, { detail: 1 });
    expect(current()).toBe('profile');
    fireEvent.click(scoring); // a key
    expect(current()).toBe('scoring');
    await later();
    fireEvent.click(screen.getByRole('button', { name: /^Labs/ }), { detail: 1 });
    expect(current()).toBe('labs');
  }, 10_000);

  it('opened by any other press (the nav, the menu, a link), it takes the first press', async () => {
    fireEvent.click(page({ pressed: true }), { detail: 1 });
    expect(current()).toBe('scoring');
  }, 10_000);

  it('asked by "Sign in" with no press (a key), it takes the first press', async () => {
    await settle(3100);
    fireEvent.click(page({ bySignIn: true }), { detail: 1 });
    expect(current()).toBe('scoring');
  }, 10_000);

  it('after Sign in in the Scoring row, the page it opens takes no pointer press at first', async () => {
    await settle(3100);
    fireEvent.click(page(), { detail: 1 });
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }), { detail: 1 });
    const title = await screen.findByRole('heading', { level: 2, name: 'Accounts' });
    const add = await waitFor(() => within(title.parentElement!.parentElement!).getAllByRole('button')[0]);
    const pressed = vi.fn();
    add.addEventListener('click', pressed);
    fireEvent.click(add, { detail: 1 });
    expect(pressed).not.toHaveBeenCalled();
  }, 10_000);
});

it('Sign in opens Accounts and puts focus on its title', async () => {
  world({ unchecked: 1 });
  server.use(
    http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { added: false } })),
    http.get('*/api/extension', () => HttpResponse.json({})),
  );
  render(<QueryClientProvider client={testQueryClient()}><SettingsPage /></QueryClientProvider>);
  const scoring = screen.getByRole('button', { name: /^Scoring/ });
  scoring.focus();
  fireEvent.click(scoring);
  // A page picked in the list keeps the focus where it was.
  expect(document.activeElement).toBe(scoring);
  const signIn = await screen.findByRole('button', { name: 'Sign in' });
  signIn.focus(); // fireEvent moves no focus, a press does
  fireEvent.click(signIn);
  await waitFor(() => expect(screen.getByRole('button', { name: /^Accounts/ }).getAttribute('aria-current')).toBe('page'));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: 'Accounts' })));
});
