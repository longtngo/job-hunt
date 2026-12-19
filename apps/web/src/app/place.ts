import type { SettingsTab } from '@/features/profile/SettingsPage';

export type Tab = 'inbox' | 'applying' | 'board' | 'searches' | 'activity' | 'profile';

// Where the user is in the app, as the URL's query string spells it. `section` is the Settings sub-tab, only set when tab is 'profile'.
export type Place = { tab: Tab; section: SettingsTab | null; job: number | null; chat: number | null; run: number | null };

// URL spelling -> Tab. The inbox is the default (no `tab=`) and 'profile' is spelled `settings`, so neither is a key here.
// A Map, not an object: `?tab=constructor` must not find Object.prototype members.
const TAB_OF = new Map<string, Tab>([['board', 'board'], ['applying', 'applying'], ['searches', 'searches'], ['activity', 'activity'], ['settings', 'profile']]);
// A Record, so a new SettingsTab member fails to compile here until it is listed.
const SECTIONS = Object.keys({ profile: 1, apply: 1, integrations: 1, 'ai-tools': 1, chat: 1, labs: 1, extension: 1 } satisfies Record<SettingsTab, 1>) as SettingsTab[];
// Up to 15 digits, no leading zero: stays below Number.MAX_SAFE_INTEGER, and anything else is not an id we wrote.
const ID = /^[1-9]\d{0,14}$/;

const id = (v: string | null) => (v !== null && ID.test(v) ? Number(v) : null);

export function parsePlace(search: string): Place {
  const q = new URLSearchParams(search);
  const tab = TAB_OF.get(q.get('tab') ?? '') ?? 'inbox';
  const s = q.get('section');
  const section = tab === 'profile' ? (SECTIONS.find((x) => x === s) ?? 'profile') : null;
  const chat = id(q.get('chat'));
  // A chat is a run's conversation window, so the two never show together; the chat wins.
  return { tab, section, job: id(q.get('job')), chat, run: chat === null ? id(q.get('run')) : null };
}

export function formatPlace(p: Place): string {
  const q: string[] = [];
  if (p.tab !== 'inbox') q.push(`tab=${p.tab === 'profile' ? 'settings' : p.tab}`);
  if (p.tab === 'profile') q.push(`section=${p.section ?? 'profile'}`);
  if (p.job !== null) q.push(`job=${p.job}`);
  if (p.chat !== null) q.push(`chat=${p.chat}`);
  else if (p.run !== null) q.push(`run=${p.run}`);
  return q.length ? `?${q.join('&')}` : '';
}

// Whether moving from a to b should replace the history entry rather than push one: only a change of section or job
// within the same screen. Appearing or vanishing job/chat/run, or a different tab, is a new place.
export const replaces = (a: Place, b: Place): boolean => {
  const flat = (p: Place) => formatPlace({ ...p, section: null, job: p.job === null ? null : 1 });
  return flat(a) === flat(b);
};
