import { useCallback, useEffect, useReducer, useState } from 'react';
import type { PanelMode } from '../applying/ApplyPanel';

export type PanelTab =
  | {
      kind: 'apply';
      runId: number;
      jobId: number;
      mode: Exclude<PanelMode, 'tab'>;
    }
  | { kind: 'chat'; jobId: number };
export type PanelState = {
  tabs: PanelTab[];
  active: number | null;
  open: boolean;
};
export type PanelAction =
  | { type: 'openRun'; runId: number; jobId: number }
  | { type: 'openChat'; jobId: number }
  | { type: 'close'; index: number }
  | { type: 'closeAll' }
  | { type: 'setMode'; runId: number; mode: Exclude<PanelMode, 'tab'> }
  | { type: 'focus'; index: number }
  | { type: 'hide' }
  | { type: 'show' };

const isVisible = (t: PanelTab) => t.kind === 'chat' || t.mode === 'side';
const visibleOf = (tabs: PanelTab[]) =>
  tabs.flatMap((t, i) => (isVisible(t) ? [i] : []));
export const visible = (s: PanelState): number[] => visibleOf(s.tabs);
const lastVisible = (tabs: PanelTab[]) => visibleOf(tabs).at(-1) ?? null;
// The active tab stays active while it is still visible; else the last visible tab.
const keepActive = (tabs: PanelTab[], active: number | null) =>
  active !== null && isVisible(tabs[active]) ? active : lastVisible(tabs);

export const initialPanel: PanelState = { tabs: [], active: null, open: false };

export function sidePanelReducer(s: PanelState, a: PanelAction): PanelState {
  switch (a.type) {
    case 'openRun': {
      const side = {
        kind: 'apply',
        runId: a.runId,
        jobId: a.jobId,
        mode: 'side',
      } as const;
      let i = s.tabs.findIndex(
        (t) => t.kind === 'apply' && t.runId === a.runId,
      );
      if (i < 0)
        i = s.tabs.findIndex((t) => t.kind === 'apply' && t.jobId === a.jobId);
      const tabs =
        i < 0 ? [...s.tabs, side] : s.tabs.map((t, j) => (j === i ? side : t));
      return { tabs, active: i < 0 ? tabs.length - 1 : i, open: true };
    }
    case 'openChat': {
      const i = s.tabs.findIndex(
        (t) => t.kind === 'chat' && t.jobId === a.jobId,
      );
      if (i >= 0) return { ...s, active: i, open: true };
      return {
        tabs: [...s.tabs, { kind: 'chat', jobId: a.jobId }],
        active: s.tabs.length,
        open: true,
      };
    }
    case 'close': {
      if (!s.tabs[a.index]) return s;
      const tabs = s.tabs.filter((_, j) => j !== a.index);
      const active = keepActive(
        tabs,
        s.active === null || s.active === a.index
          ? null
          : s.active - (s.active > a.index ? 1 : 0),
      );
      return { ...s, tabs, active, open: s.open && active !== null };
    }
    case 'closeAll':
      return { tabs: [], active: null, open: false };
    case 'setMode': {
      const i = s.tabs.findIndex(
        (t) => t.kind === 'apply' && t.runId === a.runId,
      );
      if (i < 0) return s;
      // At most one non-side tab: every other apply tab goes back to 'side'.
      const tabs = s.tabs.map(
        (t, j): PanelTab =>
          t.kind === 'apply' &&
          (j === i || (a.mode !== 'side' && t.mode !== 'side'))
            ? { ...t, mode: j === i ? a.mode : 'side' }
            : t,
      );
      const active = a.mode === 'side' ? i : keepActive(tabs, s.active);
      // Back to the panel shows it, even from a floating run that left nothing visible (open went false then).
      return { ...s, tabs, active, open: a.mode === 'side' || (s.open && active !== null) };
    }
    case 'focus':
      return visible(s).includes(a.index) ? { ...s, active: a.index } : s;
    case 'hide':
      return { ...s, open: false };
    case 'show': {
      // Reopens what hide closed; never opens onto nothing visible (no blank panel).
      const active = keepActive(s.tabs, s.active);
      return { ...s, active, open: active !== null };
    }
  }
}

const KEY = 'jh.sidePanelWidth';
const DEFAULT_WIDTH = 520;
export const clampWidth = (w: number, viewport: number) =>
  Math.max(320, Math.min(w, Math.min(900, viewport - 360)));

function readWidth(): number {
  try {
    const n = Number(localStorage.getItem(KEY));
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

export function useSidePanel(initialChat?: number | null) {
  const [state, dispatch] = useReducer(
    sidePanelReducer,
    initialChat,
    (jobId): PanelState =>
      jobId == null
        ? initialPanel
        : { tabs: [{ kind: 'chat', jobId }], active: 0, open: true },
  );
  const [raw, setRaw] = useState(readWidth);
  const [viewport, setViewport] = useState(window.innerWidth);
  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  // The raw width is kept so it regrows when the window does; it is clamped on read.
  const setWidth = useCallback((w: number) => {
    if (!Number.isFinite(w)) return;
    setRaw(w);
    try {
      localStorage.setItem(KEY, String(w));
    } catch {
      /* private mode: width lasts the session */
    }
  }, []);
  return { state, dispatch, width: clampWidth(raw, viewport), setWidth };
}
