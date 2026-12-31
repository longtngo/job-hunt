export class ApiError extends Error {
  constructor(public status: number, message: string, public tail?: string) { super(message); } // `tail`: a failed server start's output (the AI tools add route)
}

/** True when the server answered 400, which for these forms means it refused what was typed. Any other status (a 409 that is not about one field, a 5xx, a dropped connection) is false: classified positively. A caller whose 409 does name one field checks that itself. */
export const inputRefused = (e: unknown): e is ApiError => e instanceof ApiError && e.status === 400;

/** True when the server answered 404: the thing asked for by id is not there (a link to a deleted job or run). That is the answer, not an outage. */
export const notFound = (e: unknown): e is ApiError => e instanceof ApiError && e.status === 404;

// Nest errors are JSON with a message (string, or an array from validation). Anything else (a proxy's empty 502, an HTML error page) says
// in plain words what happened, never a bare status; every caller and every toast reads through here.
export const NO_REASON = "The request didn't go through.";
export const DOWN = "The app's server isn't answering. Try again in a moment.";
export function errorText(raw: string, status: number): string {
  try {
    const m: unknown = JSON.parse(raw)?.message;
    if (typeof m === 'string' && m) return m;
    if (Array.isArray(m) && m.length && m.every((x) => typeof x === 'string')) return m.join('; ');
  } catch { /* not JSON */ }
  if (status === 502 || status === 503 || status === 504) return DOWN;
  return status >= 500 ? 'Something went wrong on the server. Try again.' : NO_REASON;
}

function tailOf(raw: string): string | undefined {
  try { const t: unknown = JSON.parse(raw)?.tail; return typeof t === 'string' ? t : undefined; } catch { return undefined; }
}

/** A write that would have to wait for one still out, pressed with no connection: it is refused at the press, not sent later. */
export const noAnswer = () => new ApiError(503, DOWN);

// Resolved against the page origin so relative paths also work under Node's fetch (tests).
async function send(method: string, path: string, body?: unknown, signal?: AbortSignal, keepalive?: boolean): Promise<Response> {
  const isForm = body instanceof FormData;
  const res = await fetch(new URL(`/api/${path}`, window.location.origin), {
    method,
    signal,
    keepalive, // outlives the page: words being saved as it is left
    headers: { 'x-job-hunt': '1', ...(body !== undefined && !isForm && { 'content-type': 'application/json' }) },
    ...(body !== undefined && { body: isForm ? body : JSON.stringify(body) }),
  }).catch((e: unknown) => { throw (e as Error)?.name === 'AbortError' ? e : new ApiError(503, DOWN); }); // a refused connection reads as the proxy's 503, so callers treat both outages alike
  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    throw new ApiError(res.status, errorText(raw, res.status), tailOf(raw));
  }
  return res;
}

export async function api<T = unknown>(method: string, path: string, body?: unknown, signal?: AbortSignal, keepalive?: boolean): Promise<T> {
  const text = await (await send(method, path, body, signal, keepalive)).text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** A file and the name the server gives it (Content-Disposition); the same errors as `api`. */
export async function apiBlob(path: string, signal?: AbortSignal): Promise<{ blob: Blob; name: string | null }> {
  const res = await send('GET', path, undefined, signal);
  return { blob: await res.blob(), name: /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? null };
}
