import { awayApplying, isSystemStatus, type ClosedEntry, type DuplicateEntry, type JobSummary, type RejectedEntry } from '@jh/shared';
import { upNext } from './follow-up';

/** Every place a job can be and its name, in the order they are listed. */
export const PLACE_NAMES = {
  decide: 'To decide', follow: 'Follow up', applying: 'Applying', applied: 'Applied', screening: 'Screening', interviewing: 'Interviewing', offered: 'Offered',
  negotiation: 'Negotiation', snoozed: 'Snoozed', filtered: 'Filtered', unread: 'Could not be read', finished: 'Finished',
} as const;
export type JobPlace = keyof typeof PLACE_NAMES;
export const PLACES = Object.keys(PLACE_NAMES) as JobPlace[];

/** `today` is the browser's calendar day; the three lists are GET /api/jobs's own. */
export interface PlaceContext { today: string; rejected: readonly Pick<RejectedEntry, 'jobId'>[]; duplicates?: readonly Pick<DuplicateEntry, 'jobId'>[]; closed?: readonly Pick<ClosedEntry, 'jobId'>[]; /** Folded links listed above Filtered's jobs (backlog 289): they are no jobs, but the jobs under them are grouped. */ links?: readonly { jobId: number }[] }

/** Why the app put a job in Filtered, in the order its groups are listed. */
export const FILTERED_KINDS = ['closed', 'copy', 'score'] as const;
export type FilteredKind = (typeof FILTERED_KINDS)[number];
export function filteredKinds({ rejected, duplicates = [], closed = [] }: Omit<PlaceContext, 'today'>) {
  const kinds = new Map<number, FilteredKind>();
  for (const e of rejected) kinds.set(e.jobId, 'score');
  for (const e of duplicates) kinds.set(e.jobId, 'copy');
  for (const e of closed) kinds.set(e.jobId, 'closed');
  return kinds;
}

/** Is the job in the Follow up list: a due date, and neither put off (Snoozed) nor with the agent. An undecided job is in it while it
 * stays in To decide, so a list asks this, not `placeOf`. */
export const inFollowUp = (j: JobSummary, today: string) => upNext([j], today).length > 0 && j.status !== 'snoozed' && !awayApplying(j);

/** What orders the due follow-ups first, by date: every other job after them. */
export const dueKey = (j: JobSummary, today: string) => (inFollowUp(j, today) ? j.followUpOn! : '9999');

/** The one place a job is in. */
export function placeOf(j: JobSummary, { today, rejected, duplicates = [], closed = [] }: PlaceContext): JobPlace {
  // What the user said last, Finished or Snoozed, wins over a run left open: the job must be where they put it.
  if (awayApplying(j) && j.status !== 'done' && j.status !== 'snoozed') return 'applying';
  if (!isSystemStatus(j.status) && inFollowUp(j, today)) return 'follow';
  // ponytail: a scan per job; index the ids if the rejected list ever grows into the thousands.
  const mine = (e: { jobId: number }) => e.jobId === j.id;
  if (rejected.some(mine) || duplicates.some(mine) || closed.some(mine)) return 'filtered';
  // A copy stopped by its flag waits for the user's answer, so it is one to decide; so is a job being read, and one whose research or
  // scoring failed. Only a failed read is a link that could not be read.
  if (j.status === 'initialized') return j.error?.run === 'read' && !j.progress && !j.stopped ? 'unread' : 'decide';
  if (j.status === 'ingested') return 'decide';
  return j.status === 'done' ? 'finished' : j.status;
}

/** The Inbox's lists, and the links that could not be read. */
export const INBOX_LISTS = ['decide', 'follow', 'snoozed', 'filtered'] as const;
export type ListId = (typeof INBOX_LISTS)[number] | 'unread';

/** A job being read from a link: To decide folds these into one line, so they are no rows. */
export const beingRead = (j: JobSummary) => j.status === 'initialized' && !!j.progress && !j.byHand && !j.stopped;
/** The jobs a list draws as rows, in its order: what previous, next and "After you decide" step through. */
export const rowIds = (lists: Record<ListId, JobSummary[]>, list: ListId) => lists[list].filter((j) => list !== 'decide' || !beingRead(j)).map((j) => j.id);

const byFit = (a: JobSummary, b: JobSummary) => (b.score ?? -1) - (a.score ?? -1);
// No wake date sorts last. Date.parse: offsets differ.
const wake = (j: JobSummary) => (j.snoozeUntil ? Date.parse(j.snoozeUntil) : Number.MAX_SAFE_INTEGER);

/** Every Inbox list, in its order: the counts in the top bar, on the list buttons and the lists themselves all come from here.
 * To decide: a possible copy first of all, then best fit. Follow up: the most overdue first. Snoozed: soonest back first. Filtered: newest first,
 * by group (closed posts, copies, low scores) once the server sends `closed`. */
export function inboxLists(jobs: readonly JobSummary[], ctx: PlaceContext) {
  const at = new Map<number, string>([...ctx.rejected, ...(ctx.duplicates ?? []), ...(ctx.closed ?? [])].map((e) => [e.jobId, (e as { at?: string }).at ?? '']));
  const lists: Record<ListId, JobSummary[]> = { decide: [], follow: upNext([...jobs], ctx.today).filter((j) => inFollowUp(j, ctx.today)), snoozed: [], filtered: [], unread: [] };
  for (const j of jobs) {
    const p = placeOf(j, ctx);
    if (p === 'decide' || p === 'snoozed' || p === 'filtered' || p === 'unread') lists[p].push(j);
  }
  lists.decide.sort((a, b) => Number(b.stopped) - Number(a.stopped) || byFit(a, b));
  lists.snoozed.sort((a, b) => wake(a) - wake(b));
  const kinds = filteredKinds(ctx);
  const rank = (j: JobSummary) => (ctx.closed || ctx.links?.length ? FILTERED_KINDS.indexOf(kinds.get(j.id)!) : 0);
  lists.filtered.sort((a, b) => rank(a) - rank(b) || at.get(b.id)!.localeCompare(at.get(a.id)!));
  return lists;
}

/** The Board's columns, then Finished (its own list). */
export const BOARD_STAGES = ['applied', 'screening', 'interviewing', 'offered', 'negotiation'] as const;
export type Stage = (typeof BOARD_STAGES)[number] | 'finished';
export const isBoardStage = (s: string): s is (typeof BOARD_STAGES)[number] => (BOARD_STAGES as readonly string[]).includes(s);

/** Where a job is on the Board; null for one that is not on it: undecided, snoozed, filtered or with the agent, each in its own place. */
export function stageOf(j: JobSummary, ctx: PlaceContext): Stage | null {
  // A job in a stage is always in its column, though Follow up (due) or Applying (an open run) has it too.
  if (isBoardStage(j.status)) return j.status;
  return placeOf(j, ctx) === 'finished' ? 'finished' : null;
}

/** Each column in its order (what is due first, the most overdue first, then best fit), and Finished newest first. */
export function boardLists(jobs: readonly JobSummary[], ctx: PlaceContext) {
  const lists: Record<Stage, JobSummary[]> = { applied: [], screening: [], interviewing: [], offered: [], negotiation: [], finished: [] };
  for (const j of jobs) { const s = stageOf(j, ctx); if (s) lists[s].push(j); }
  for (const s of BOARD_STAGES) lists[s].sort((a, b) => dueKey(a, ctx.today).localeCompare(dueKey(b, ctx.today)) || byFit(a, b));
  lists.finished.sort((a, b) => Date.parse(b.statusChangedAt) - Date.parse(a.statusChangedAt));
  return lists;
}
