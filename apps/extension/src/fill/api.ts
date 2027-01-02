// The fill's calls to the app, made by the worker only and sent by send.ts. `f` and `ms` are injectable for the
// specs. A paired desktop app takes no fill yet (PAIRED_ROUTES in the API), so nothing goes out to one.
import type { FillReply, FormReading } from '@jh/shared';
import { fillFetch, isDesktop, type FetchLike, type Target } from '../send';

/** POST answers once the rules have run, with the AI still pending. Below the 30 s a worker's fetch is not to be relied past (design P5). */
export const POST_TIMEOUT_MS = 25_000;
export const READ_TIMEOUT_MS = 10_000;

const HEADERS = { 'content-type': 'application/json', 'x-job-hunt': '1' };

export type AskResult =
  | { ok: true; reply: FillReply }
  | { ok: false; why: 'no-address' | 'desktop' | 'offline' | 'old-app' | 'busy' | 'failed'; text?: string };

type Opts = { f?: FetchLike; ms?: number };

const isReply = (v: unknown): v is FillReply =>
  typeof (v as FillReply | null)?.id === 'string' && Array.isArray((v as FillReply).items);

/** null: the app was not reached in time. */
async function call(target: Target, rest: string, init: RequestInit, ms: number, f: FetchLike): Promise<Response | null> {
  if (isDesktop(target)) return null;
  return fillFetch(target, rest, { ...init, headers: HEADERS, signal: AbortSignal.timeout(ms) }, f);
}

export async function postFill(target: Target, body: unknown, { f = fetch, ms = POST_TIMEOUT_MS }: Opts = {}): Promise<AskResult> {
  if (target.address === '') return { ok: false, why: 'no-address' };
  if (isDesktop(target)) return { ok: false, why: 'desktop' };
  const res = await call(target, '', { method: 'POST', body: JSON.stringify(body) }, ms, f);
  if (res === null) return { ok: false, why: 'offline' };
  if (res.status === 404) return { ok: false, why: 'old-app' };
  const json: unknown = await res.json().catch(() => null);
  if (res.status === 409) {
    const text = (json as { message?: unknown } | null)?.message;
    return { ok: false, why: 'busy', ...(typeof text === 'string' && { text }) };
  }
  return res.ok && isReply(json) ? { ok: true, reply: json } : { ok: false, why: 'failed' };
}

/** That essay again without the context folders (backlog 300): the run as it now stands. */
export async function postPlain(target: Target, id: string, field: string, { f = fetch, ms = READ_TIMEOUT_MS }: Opts = {}): Promise<FillReply | undefined> {
  const res = await call(target, `/${encodeURIComponent(id)}/plain`, { method: 'POST', body: JSON.stringify({ field }) }, ms, f);
  const json: unknown = res?.ok ? await res.json().catch(() => null) : null;
  return isReply(json) ? json : undefined;
}

/** 'gone': the app no longer holds the run (30 minutes, a restart). Anything else that is not a reply may be tried again. */
export async function getFill(target: Target, id: string, { f = fetch, ms = READ_TIMEOUT_MS }: Opts = {}): Promise<FillReply | 'gone' | 'failed'> {
  const res = await call(target, `/${encodeURIComponent(id)}`, { method: 'GET' }, ms, f);
  if (res?.status === 404) return 'gone';
  const json: unknown = res?.ok ? await res.json().catch(() => null) : null;
  return isReply(json) ? json : 'failed';
}

/** The page's jobs, link, unlink and their Undo (backlog 69). `text`: why the app would not. */
export async function postPage<T>(target: Target, rest: '/jobs' | '/link' | '/unlink' | '/link/undo' | '/sent' | '/sent/undo', body: unknown, { f = fetch, ms = READ_TIMEOUT_MS }: Opts = {}): Promise<{ ok: true; reply: T } | { ok: false; why: 'offline' | 'failed'; text?: string }> {
  const res = target.address === '' ? null : await call(target, rest, { method: 'POST', body: JSON.stringify(body) }, ms, f);
  if (res === null) return { ok: false, why: 'offline' };
  const json: unknown = await res.json().catch(() => null);
  if (res.ok && json !== null) return { ok: true, reply: json as T };
  const text = (json as { message?: unknown } | null)?.message;
  return { ok: false, why: 'failed', ...((res.status === 409 || res.status === 400) && typeof text === 'string' && { text }) };
}

/** The AI's reading of a form (backlog 5): its start, or how far it is. undefined: the app gave no word of it. */
export async function postRead(target: Target, body: unknown, { f = fetch, ms = READ_TIMEOUT_MS }: Opts = {}): Promise<FormReading | undefined> {
  const res = target.address === '' ? null : await call(target, '/read', { method: 'POST', body: JSON.stringify(body) }, ms, f);
  return asReading(res);
}
export async function getRead(target: Target, id: string, { f = fetch, ms = READ_TIMEOUT_MS }: Opts = {}): Promise<FormReading | undefined> {
  return asReading(await call(target, `/read/${encodeURIComponent(id)}`, { method: 'GET' }, ms, f));
}
export async function stopRead(target: Target, id: string, { f = fetch, ms = READ_TIMEOUT_MS }: Opts = {}): Promise<void> {
  await call(target, `/read/${encodeURIComponent(id)}`, { method: 'DELETE' }, ms, f);
}
async function asReading(res: Response | null): Promise<FormReading | undefined> {
  const r = res?.ok ? ((await res.json().catch(() => null)) as FormReading | null) : null;
  return r && ('refused' in r || (typeof r.id === 'string' && (r.state !== 'done' || (Array.isArray(r.questions) && Array.isArray(r.aimedAtAi))))) ? r : undefined;
}

/** Stop. A run the app cannot be told about is dropped there after 30 minutes. */
export async function deleteFill(target: Target, id: string, { f = fetch, ms = READ_TIMEOUT_MS }: Opts = {}): Promise<void> {
  await call(target, `/${encodeURIComponent(id)}`, { method: 'DELETE' }, ms, f);
}
