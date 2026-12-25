/** What the tabs showed last: drawn while the reads are still out, so that no tab moves under a press once they land. */
export interface Tabs { applying: boolean; count: number | null; needsYou: number; inbox: number; fresh: number; searching: boolean }

const KEY = 'jh.tabs';
const NONE: Tabs = { applying: false, count: null, needsYou: 0, inbox: 0, fresh: 0, searching: false };

export function readTabs(): Tabs {
  try { return { ...NONE, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Tabs>) }; } catch { return NONE; }
}
export function saveTabs(t: Tabs) {
  try { localStorage.setItem(KEY, JSON.stringify(t)); } catch { /* storage unavailable: the tabs fill in as the reads land */ }
}
