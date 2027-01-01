/** What the tabs showed last: drawn while the reads are still out, so that no tab moves under a press once they land. */
export interface Tabs { applying: boolean; count: number | null; needsYou: number; searching: boolean; resumes: boolean; /** Resumes waiting for the person. */ toReview: number }

const KEY = 'jh.tabs';
const NONE: Tabs = { applying: false, count: null, needsYou: 0, searching: false, resumes: false, toReview: 0 };

export function readTabs(): Tabs {
  try { return { ...NONE, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Tabs>) }; } catch { return NONE; }
}
export function saveTabs(t: Tabs) {
  try { localStorage.setItem(KEY, JSON.stringify(t)); } catch { /* storage unavailable: the tabs fill in as the reads land */ }
}
