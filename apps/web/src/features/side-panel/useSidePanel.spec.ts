import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clampWidth,
  initialPanel,
  sidePanelReducer as r,
  useSidePanel,
  visible,
  type PanelAction,
  type PanelState,
  type PanelTab,
} from './useSidePanel';

const run = (s: PanelState, runId: number, jobId: number) =>
  r(s, { type: 'openRun', runId, jobId });
const chat = (s: PanelState, jobId: number) =>
  r(s, { type: 'openChat', jobId });
const mode = (
  s: PanelState,
  runId: number,
  m: 'side' | 'expanded' | 'floating',
) => r(s, { type: 'setMode', runId, mode: m });
const activeTab = (s: PanelState): PanelTab | null =>
  s.active === null ? null : s.tabs[s.active];

function check(s: PanelState) {
  const chats = s.tabs.filter((t) => t.kind === 'chat').map((t) => t.jobId);
  const applies = s.tabs.flatMap((t) => (t.kind === 'apply' ? [t] : []));
  expect(new Set(chats).size).toBe(chats.length); // I6
  expect(new Set(applies.map((t) => t.jobId)).size).toBe(applies.length); // I6
  expect(new Set(applies.map((t) => t.runId)).size).toBe(applies.length); // I6
  expect(applies.filter((t) => t.mode !== 'side').length).toBeLessThanOrEqual(
    1,
  ); // I12
  const vis = visible(s);
  if (s.active !== null) expect(vis).toContain(s.active); // I12
  if (s.open) expect(vis.length).toBeGreaterThan(0); // no blank screen
}

describe('sidePanelReducer', () => {
  it('openRun appends, opens and activates', () => {
    const s = run(initialPanel, 1, 10);
    expect(s).toEqual({
      tabs: [{ kind: 'apply', runId: 1, jobId: 10, mode: 'side' }],
      active: 0,
      open: true,
    });
  });
  it('openRun on the same run focuses it and brings it back to side', () => {
    let s = chat(run(initialPanel, 1, 10), 5);
    s = mode(s, 1, 'expanded');
    s = run(s, 1, 10);
    expect(s.tabs).toHaveLength(2);
    expect(s.tabs[0]).toMatchObject({ runId: 1, mode: 'side' });
    expect(s.active).toBe(0);
  });
  it('openRun for a new run of the same job replaces the tab, even if expanded (I6)', () => {
    let s = mode(run(initialPanel, 1, 10), 1, 'expanded');
    s = run(s, 2, 10);
    expect(s.tabs).toEqual([
      { kind: 'apply', runId: 2, jobId: 10, mode: 'side' },
    ]);
    expect(s.active).toBe(0);
  });
  it('openRun replaces in place, keeping tab order', () => {
    let s = run(run(initialPanel, 1, 10), 2, 20);
    s = run(s, 3, 10);
    expect(s.tabs.map((t) => t.kind === 'apply' && t.runId)).toEqual([3, 2]);
    expect(s.active).toBe(0);
  });
  it('openChat twice gives one tab and focuses it (I6)', () => {
    let s = chat(chat(initialPanel, 7), 8);
    s = chat(s, 7);
    expect(s.tabs).toHaveLength(2);
    expect(s.active).toBe(0);
    expect(s.open).toBe(true);
  });
  it('every open action reopens a hidden panel', () => {
    const hidden = r(chat(initialPanel, 1), { type: 'hide' });
    expect(hidden.open).toBe(false);
    expect(chat(hidden, 1).open).toBe(true);
    expect(run(hidden, 1, 1).open).toBe(true);
  });
  it('expanding the active tab with a chat beside moves active to the chat', () => {
    const s = mode(chat(run(initialPanel, 1, 10), 5), 1, 'expanded');
    expect(activeTab(s)).toEqual({ kind: 'chat', jobId: 5 });
  });
  it('expanding the only tab leaves active null', () => {
    expect(mode(run(initialPanel, 1, 10), 1, 'floating').active).toBeNull();
  });
  it('expand run 2 then run 1: run 2 returns to side', () => {
    let s = run(run(initialPanel, 1, 10), 2, 20);
    s = mode(mode(s, 2, 'expanded'), 1, 'expanded');
    expect(s.tabs.map((t) => t.kind === 'apply' && t.mode)).toEqual([
      'expanded',
      'side',
    ]);
  });
  it('setMode side makes it active; unknown run changes nothing', () => {
    let s = mode(chat(run(initialPanel, 1, 10), 5), 1, 'expanded');
    s = mode(s, 1, 'side');
    expect(s.active).toBe(0);
    expect(mode(s, 99, 'expanded')).toBe(s);
  });
  it('a lone run popped out and docked again reopens the panel', () => {
    const s = mode(mode(run(initialPanel, 1, 10), 1, 'floating'), 1, 'side');
    expect(s.open).toBe(true);
    expect(s.active).toBe(0);
  });
  it('close removes and moves active to the last visible tab or null', () => {
    let s = chat(run(run(initialPanel, 1, 10), 2, 20), 5); // active = chat at 2
    s = r(s, { type: 'close', index: 0 });
    expect(activeTab(s)).toEqual({ kind: 'chat', jobId: 5 });
    s = r(r(s, { type: 'close', index: 0 }), { type: 'close', index: 0 });
    expect(s.active).toBeNull();
    expect(r(s, { type: 'close', index: 3 })).toBe(s);
  });
  it('closing a background tab keeps the active tab; closing the active one falls to the last visible', () => {
    const s = chat(run(run(initialPanel, 1, 10), 2, 20), 5); // active = chat at 2
    const f = r(s, { type: 'focus', index: 0 });
    expect(r(f, { type: 'close', index: 2 }).active).toBe(0); // background tab after it
    expect(r(r(s, { type: 'focus', index: 1 }), { type: 'close', index: 0 }).active).toBe(0); // before it: index remapped
    expect(r(f, { type: 'close', index: 0 }).active).toBe(1); // the active one: last visible
  });
  it('setMode expanded/floating on a background run keeps the active tab when it stays visible', () => {
    const s = r(chat(run(run(initialPanel, 1, 10), 2, 20), 5), { type: 'focus', index: 1 });
    expect(mode(s, 1, 'floating').active).toBe(1);
    expect(mode(s, 2, 'expanded').active).toBe(2); // the active tab went hidden: last visible
  });
  it('close skips a hidden expanded tab when choosing active', () => {
    let s = mode(chat(run(initialPanel, 1, 10), 5), 1, 'expanded');
    s = r(s, { type: 'close', index: 1 });
    expect(s.active).toBeNull();
  });
  it('closeAll and closing the last visible tab hide the panel (no blank screen)', () => {
    const s = chat(initialPanel, 1);
    expect(r(s, { type: 'closeAll' })).toEqual({
      tabs: [],
      active: null,
      open: false,
    });
    expect(r(s, { type: 'close', index: 0 }).open).toBe(false);
    expect(mode(run(initialPanel, 1, 10), 1, 'expanded').open).toBe(false);
    const two = chat(mode(run(initialPanel, 1, 10), 1, 'expanded'), 5);
    expect(r(two, { type: 'close', index: 1 }).open).toBe(false);
    expect(r(chat(two, 6), { type: 'close', index: 1 }).open).toBe(true);
  });
  it('setMode side does not demote the other non-side tab', () => {
    let s = mode(run(run(initialPanel, 1, 10), 2, 20), 2, 'expanded');
    s = mode(s, 1, 'side');
    expect(s.tabs.map((t) => t.kind === 'apply' && t.mode)).toEqual([
      'side',
      'expanded',
    ]);
  });
  it('closeAll empties; focus only accepts a visible tab; hide keeps tabs', () => {
    const s = mode(chat(run(initialPanel, 1, 10), 5), 1, 'expanded');
    expect(r(s, { type: 'focus', index: 0 })).toBe(s); // hidden
    expect(r(s, { type: 'focus', index: 9 })).toBe(s);
    expect(r(chat(s, 6), { type: 'focus', index: 1 }).active).toBe(1);
    expect(r(s, { type: 'hide' }).tabs).toHaveLength(2);
    expect(r(s, { type: 'closeAll' })).toMatchObject({
      tabs: [],
      active: null,
    });
  });

  it('seeded random walk keeps I6 and I12 (2000 x 12)', () => {
    let seed = 20261130;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (n: number) => Math.floor(rnd() * n);
    for (let n = 0; n < 2000; n++) {
      let s = initialPanel;
      for (let k = 0; k < 12; k++) {
        // a run belongs to one job, as on the server: runs 1 and 4 share job 2
        const openRun = (runId: number): PanelAction => ({
          type: 'openRun',
          runId,
          jobId: (runId % 3) + 1,
        });
        const a: PanelAction[] = [
          openRun(1 + pick(5)),
          { type: 'openChat', jobId: 1 + pick(3) },
          { type: 'close', index: pick(5) },
          { type: 'closeAll' },
          {
            type: 'setMode',
            runId: 1 + pick(5),
            mode: (['side', 'expanded', 'floating'] as const)[pick(3)],
          },
          { type: 'focus', index: pick(5) },
          { type: 'hide' },
          { type: 'show' },
        ];
        s = r(s, a[pick(a.length)]);
        check(s);
      }
    }
  });
});

describe('show', () => {
  const step = (s: PanelState, type: 'hide' | 'show') => r(s, { type });
  it('after hide reopens with the same active tab', () => {
    const s = chat(chat(initialPanel, 1), 2);
    const shown = step(step(s, 'hide'), 'show');
    expect(step(s, 'hide').open).toBe(false);
    expect(shown).toEqual({ ...s, active: 1, open: true });
  });
  it('with no tabs stays closed', () => {
    expect(step(initialPanel, 'show')).toEqual(initialPanel);
  });
  it('with only a floating tab stays closed (nothing visible to show)', () => {
    const s = mode(run(initialPanel, 1, 10), 1, 'floating');
    expect(step(s, 'show').open).toBe(false);
    expect(step(s, 'show').active).toBeNull();
  });
  it('falls back to the last visible tab when the active one is not visible', () => {
    const s = mode(chat(run(initialPanel, 1, 10), 5), 1, 'floating');
    // A defensive guard: no reducer path leaves a hidden panel pointing at a floating tab; this hand-built state checks show() would not trust it.
    const hidden = { ...step(s, 'hide'), active: 0 };
    expect(step(hidden, 'show')).toMatchObject({ active: 1, open: true });
  });
});

describe('clampWidth', () => {
  it.each([
    [100, 1280, 320],
    [2000, 1280, 900],
    [800, 1000, 640],
    [500, 600, 320],
  ])('clampWidth(%i, %i) = %i', (w, v, out) =>
    expect(clampWidth(w, v)).toBe(out),
  );
});

describe('useSidePanel start', () => {
  it('starts with one open chat when given a job id', () => {
    const { result } = renderHook(() => useSidePanel(5));
    expect(result.current.state).toEqual({
      tabs: [{ kind: 'chat', jobId: 5 }],
      active: 0,
      open: true,
    });
  });
  it.each([[undefined], [null]])('starts as initialPanel given %s', (v) => {
    const { result } = renderHook(() => useSidePanel(v));
    expect(result.current.state).toEqual(initialPanel);
  });
});

describe('useSidePanel width', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });
  it('defaults to 520 when localStorage throws, and setWidth survives it', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('x');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('x');
    });
    const { result } = renderHook(() => useSidePanel());
    expect(result.current.width).toBe(520);
    act(() => result.current.setWidth(400));
    expect(result.current.width).toBe(400);
  });
  it('persists, restores, and re-clamps on resize', () => {
    vi.stubGlobal('innerWidth', 1280);
    const a = renderHook(() => useSidePanel());
    act(() => a.result.current.setWidth(800));
    expect(localStorage.getItem('jh.sidePanelWidth')).toBe('800');
    expect(renderHook(() => useSidePanel()).result.current.width).toBe(800);
    act(() => {
      vi.stubGlobal('innerWidth', 1000);
      window.dispatchEvent(new Event('resize'));
    });
    expect(a.result.current.width).toBe(640);
  });
  it('regrows to the stored width when the window widens; ignores NaN/Infinity', () => {
    vi.stubGlobal('innerWidth', 1000);
    const { result } = renderHook(() => useSidePanel());
    act(() => result.current.setWidth(800)); // dragged while narrow
    expect(result.current.width).toBe(640);
    act(() => {
      vi.stubGlobal('innerWidth', 1280);
      window.dispatchEvent(new Event('resize'));
    });
    expect(result.current.width).toBe(800);
    act(() => {
      result.current.setWidth(NaN);
      result.current.setWidth(Infinity);
    });
    expect(result.current.width).toBe(800);
    expect(localStorage.getItem('jh.sidePanelWidth')).toBe('800');
  });
  it('ignores a garbage stored width', () => {
    localStorage.setItem('jh.sidePanelWidth', 'abc');
    expect(renderHook(() => useSidePanel()).result.current.width).toBe(520);
  });
});
