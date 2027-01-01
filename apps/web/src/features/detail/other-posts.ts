import { useSyncExternalStore } from 'react';
import { copy, type JobDetail, type OtherPost } from '@jh/shared';
import { isWeb, siteName } from '@/lib/format';

/** A post the person pressed × on: the server leaves it out of the next read, so it is kept here to show its row and Undo. */
type Kept = { item: OtherPost; index: number; removed: boolean };
type Removed = ReadonlyMap<string, Kept>;

// This page session only. A job's map is replaced on change, never mutated: it is the useSyncExternalStore snapshot.
const store = new Map<number, Removed>();
const listeners = new Set<() => void>();
const NONE: Removed = new Map();

function write(jobId: number, urlKey: string, kept: Kept) {
  store.set(jobId, new Map(removedOf(jobId)).set(urlKey, kept));
  listeners.forEach((l) => l());
}

export const removedOf = (jobId: number): Removed => store.get(jobId) ?? NONE;
export const removePost = (jobId: number, item: OtherPost, index: number) => write(jobId, item.urlKey, { item, index, removed: true });
export function restorePost(jobId: number, urlKey: string) {
  const kept = removedOf(jobId).get(urlKey);
  if (kept) write(jobId, urlKey, { ...kept, removed: false });
}
/** Forgets a kept row: the server's list alone says whether it shows. */
export function dropPost(jobId: number, urlKey: string) {
  const next = new Map(removedOf(jobId));
  next.delete(urlKey);
  store.set(jobId, next);
  listeners.forEach((l) => l());
}
/** By job and urlKey, for this page session like the kept rows, so a job opened again sees the writes still out: the row's state as the
 * server last took it, where a failed write puts it back, and how many writes were made. */
type Writes = { taken: boolean; made: number };
const writes = new Map<string, Writes>();
/** Counts one write. Only the newest of a row's writes may put the row back or drop it: a later one's answer decides otherwise. */
export function startWrite(jobId: number, urlKey: string, removed: boolean) {
  const key = `${jobId} ${urlKey}`;
  const w = writes.get(key) ?? { taken: !removed, made: 0 };
  writes.set(key, w);
  const n = ++w.made;
  return {
    took: () => { w.taken = removed; },
    newest: () => w.made === n,
    taken: () => w.taken,
    forget: () => { writes.delete(key); },
  };
}

/** Compare was opened from a job's other posts: the way back lands on that row's Compare, or, once the link is taken out, the heading. */
let came: { job: number; copy: number; on: 'compare' | 'heading' } | null = null;
export const comparing = (job: number, copy: number) => { if (came?.job !== job || came.copy !== copy) came = { job, copy, on: 'compare' }; };
export const takenFromCompare = (copy: number) => { if (came?.copy === copy) came.on = 'heading'; };
export const returning = (job: number) => (came?.job === job ? came : null);
/** A view of `job` came up: one that is neither end of the Compare ends the way back. */
export const shownJob = (job: number) => { if (came && came.job !== job && came.copy !== job) came = null; };
export const returned = () => { came = null; };

/** For tests. */
export const resetRemoved = () => { store.clear(); writes.clear(); returned(); };

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useRemoved = (jobId: number) => useSyncExternalStore(subscribe, () => removedOf(jobId));

/** The rows to show: the server's posts, with each kept one it no longer sends put back where it was. */
export function rowsOf(items: OtherPost[], kept: Removed): { item: OtherPost; removed: boolean }[] {
  // A folded link of yours has no ×: a post taken off before does not hide it.
  const rows = items.map((item) => ({ item, removed: !item.folded && kept.get(item.urlKey)?.removed === true }));
  const sent = new Set(items.map((i) => i.urlKey));
  // Lowest place first, so each later place still counts the rows put back before it.
  for (const k of [...kept.values()].sort((a, b) => a.index - b.index)) {
    if (!sent.has(k.item.urlKey)) rows.splice(k.index, 0, { item: k.item, removed: k.removed });
  }
  return rows;
}

/** Where "Open post" goes: the employer's own post when one is known and not removed, else the added link; null with neither. A copy's own page always
 * gets its own link: it can still hold posts found before the flag (`stopped`: a copy whose other job cannot be named). */
export function openPostOf(d: Pick<JobDetail, 'url' | 'otherPosts' | 'duplicateOf' | 'stopped'>, removed: Removed): { href: string; label: string } | null {
  const copyPage = d.duplicateOf !== null || d.stopped === true;
  const own = copyPage ? undefined : rowsOf(d.otherPosts?.items ?? [], removed).find((r) => r.item.employer && !r.removed && isWeb(r.item.url))?.item;
  if (own) return { href: own.url, label: copy.otherPosts.openOn(own.site, true) };
  return d.url !== '' ? { href: d.url, label: copy.otherPosts.openOn(siteName(d.url), false) } : null;
}
