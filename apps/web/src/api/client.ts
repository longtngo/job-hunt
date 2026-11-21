export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// Nest errors are JSON with a message (string, or an array from validation); anything else is shown raw.
function errorText(raw: string): string {
  try {
    const m: unknown = JSON.parse(raw)?.message;
    if (typeof m === 'string') return m;
    if (Array.isArray(m) && m.every((x) => typeof x === 'string')) return m.join('; ');
  } catch { /* not JSON */ }
  return raw;
}

// Resolved against the page origin so relative paths also work under Node's fetch (tests).
export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(new URL(`/api/${path}`, window.location.origin), {
    method,
    ...(body !== undefined && { body: isForm ? body : JSON.stringify(body), ...(!isForm && { headers: { 'content-type': 'application/json' } }) }),
  });
  if (!res.ok) throw new ApiError(res.status, errorText(await res.text().catch(() => '')) || `HTTP ${res.status}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}
