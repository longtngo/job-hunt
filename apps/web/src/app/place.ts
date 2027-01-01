import type { SettingsTab } from '@/features/profile/SettingsPage';
import type { JobSummary } from '@jh/shared';
import { inboxLists, stageOf, type ListId, type PlaceContext, type Stage } from '@/lib/lists';

export type Tab = 'inbox' | 'applying' | 'resumes' | 'board' | 'searches' | 'activity' | 'profile';

// Where the user is in the app, as the URL's query string spells it. `section` is the Settings sub-tab, only set when tab is 'profile'.
// `list` is the Inbox list, only set on the Inbox and when it is not To decide. `stage` is the Board's: Finished, or the list a phone
// shows, only set on the Board and when it is not Applied. `search` is the saved search shown and `srun` its run, only on Searches
// (`run` is an apply run's). `review` is the job whose resume's review window lies over the page. `company` is the key of the company page over the tab, which stays named under it: where Back goes. `about`:
// its research, where a job would stand.
export type Place = { tab: Tab; section: SettingsTab | null; job: number | null; chat: number | null; run: number | null; list?: Exclude<ListId, 'decide'>; stage?: Exclude<Stage, 'applied'>; search?: number; srun?: number; review?: number; company?: string; about?: true; /** The job is to open on its Progress tab, with this submitted form open (null: the newest). Read once, never written. */ showSent?: number | null; /** The job is to open on its Resume tab: only read, never written (the extension's Update resume). */ showResume?: true };

const LISTS = new Map<string, NonNullable<Place['list']>>([['follow', 'follow'], ['snoozed', 'snoozed'], ['filtered', 'filtered'], ['unread', 'unread']]);
// The Inbox's sections of before the four lists, as an address may still name one.
const ANCHORS = new Map<string, NonNullable<Place['list']>>([
  ['#inbox-upnext', 'follow'], ['#inbox-snoozed', 'snoozed'], ['#inbox-attention', 'unread'],
  ['#inbox-rejected', 'filtered'], ['#inbox-rejected-dup', 'filtered'], ['#inbox-rejected-low', 'filtered'],
]);

export const anchorList = (hash: string) => ANCHORS.get(hash);
const STAGES = new Map<string, NonNullable<Place['stage']>>((['screening', 'interviewing', 'offered', 'negotiation', 'finished'] as const).map((s) => [s, s]));

// URL spelling -> Tab. The inbox is the default (no `tab=`) and 'profile' is spelled `settings`, so neither is a key here.
// A Map, not an object: `?tab=constructor` must not find Object.prototype members.
const TAB_OF = new Map<string, Tab>([['board', 'board'], ['applying', 'applying'], ['resumes', 'resumes'], ['searches', 'searches'], ['activity', 'activity'], ['settings', 'profile']]);
// A Record, so a new SettingsTab member fails to compile here until it is listed.
const SECTIONS = Object.keys({ list: 1, profile: 1, career: 1, skills: 1, scoring: 1, learned: 1, apply: 1, integrations: 1, 'ai-tools': 1, app: 1, extension: 1, labs: 1 } satisfies Record<SettingsTab, 1>) as SettingsTab[];
// The pages a company can stand over. Settings and an apply run have their own place.
const WITH_COMPANY = new Set<Tab>(['inbox', 'board', 'searches', 'activity']);
// Up to 15 digits, no leading zero: stays below Number.MAX_SAFE_INTEGER, and anything else is not an id we wrote.
const ID = /^[1-9]\d{0,14}$/;

const id = (v: string | null) => (v !== null && ID.test(v) ? Number(v) : null);

export function parsePlace(search: string, hash = ''): Place {
  const q = new URLSearchParams(search);
  const run = id(q.get('run'));
  // A run has its page: a link to one opens Applying, wherever it was written.
  const tab = run !== null ? 'applying' : (TAB_OF.get(q.get('tab') ?? '') ?? 'inbox');
  // Chat's one setting moved to App: an address that names the old page still lands on it.
  const s = q.get('section') === 'chat' ? 'app' : q.get('section');
  const section = tab === 'profile' ? (SECTIONS.find((x) => x === s) ?? 'profile') : null;
  const chat = id(q.get('chat'));
  // The chat stands beside the open job: a link to a chat alone opens its job. On Applying the job is the run's.
  const list = tab === 'inbox' ? (LISTS.get(q.get('list') ?? '') ?? ANCHORS.get(hash)) : undefined;
  const stage = tab === 'board' ? STAGES.get(q.get('stage') ?? '') : undefined;
  const saved = tab === 'searches' ? id(q.get('search')) : null;
  const srun = tab === 'searches' ? id(q.get('srun')) : null;
  const job = id(q.get('job')) ?? (tab === 'applying' ? null : chat);
  const company = WITH_COMPANY.has(tab) ? (q.get('company') ?? '').trim() : '';
  const about = !!company && job === null && q.get('about') === '1';
  const review = id(q.get('review'));
  return { tab, section, job, chat, run, ...(list && { list }), ...(stage && { stage }), ...(saved !== null && { search: saved }), ...(srun !== null && { srun }), ...(company && { company }), ...(about && { about }), ...(review !== null && { review }), ...(job !== null && q.get('show') === 'resume' && { showResume: true as const }), ...(job !== null && q.get('show') === 'sent' && { showSent: id(q.get('sent')) }) };
}

export function formatPlace(p: Place): string {
  const q: string[] = [];
  if (p.tab !== 'inbox') q.push(`tab=${p.tab === 'profile' ? 'settings' : p.tab}`);
  if (p.tab === 'profile') q.push(`section=${p.section ?? 'profile'}`);
  if (p.tab === 'inbox' && p.list) q.push(`list=${p.list}`);
  if (p.tab === 'board' && p.stage) q.push(`stage=${p.stage}`);
  if (p.tab === 'searches' && p.search !== undefined) q.push(`search=${p.search}`);
  if (p.tab === 'searches' && p.srun !== undefined) q.push(`srun=${p.srun}`);
  const company = WITH_COMPANY.has(p.tab) && p.company;
  if (company) q.push(`company=${encodeURIComponent(company)}`);
  if (company && p.about && p.job === null) q.push('about=1');
  if (p.job !== null) q.push(`job=${p.job}`);
  if (p.tab === 'applying' && p.run !== null) q.push(`run=${p.run}`);
  if (p.chat !== null) q.push(`chat=${p.chat}`);
  if (p.review !== undefined) q.push(`review=${p.review}`);
  return q.length ? `?${q.join('&')}` : '';
}

// Whether moving from a to b should replace the history entry rather than push one: only a change of section or job
// within the same screen. Appearing or vanishing job/chat/run, or a different tab, is a new place.
export const replaces = (a: Place, b: Place): boolean => {
  // The chat follows the open job, so its number changes with the job's. Which search and run show is a choice within Searches.
  const flat = (p: Place) => formatPlace({ ...p, section: null, job: p.job === null ? null : 1, chat: p.chat === null ? null : 1, search: undefined, srun: undefined });
  return flat(a) === flat(b);
};

/** Where a followed link opens a job: the Inbox list it is in (the one asked for, when it is in that one), else the Board. Null for a job
 * that is in neither (archived, or with the agent). */
export function locate(jobs: readonly JobSummary[], id: number, ctx: PlaceContext, list: ListId): { tab: 'inbox'; list: ListId } | { tab: 'board'; stage: Stage } | null {
  const lists = inboxLists(jobs, ctx);
  // A link folded into a job (backlog 289) is in no list of jobs: its row is in Filtered.
  if (ctx.links?.some((l) => l.jobId === id)) return { tab: 'inbox', list: 'filtered' };
  const found = ([list, 'decide', 'follow', 'snoozed', 'filtered', 'unread'] as const).find((k) => lists[k].some((j) => j.id === id));
  if (found) return { tab: 'inbox', list: found };
  const job = jobs.find((j) => j.id === id);
  const stage = job && stageOf(job, ctx);
  return stage ? { tab: 'board', stage } : null;
}
