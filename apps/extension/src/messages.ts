// The message allowlist between a content script and the service worker (invariant 3). A message that does not
// parse is null and the worker ignores it; nothing else the page can send reaches the network.
export type Msg =
  // `mark`: a plus sent it, so the link's plus in every frame shows the check. The corner drop leaves it out.
  | { type: 'send'; url: string; mark?: true }
  | { type: 'state' }
  | { type: 'hello' }
  | { type: 'hide' }
  | { type: 'pos'; x: number; y: number }
  | { type: 'open'; page?: 'options' };

export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function parseMessage(m: unknown): Msg | null {
  if (typeof m !== 'object' || m === null) return null;
  const o = m as Record<string, unknown>;
  switch (o.type) {
    case 'send':
      return isHttpUrl(o.url) ? { type: 'send', url: o.url, ...(o.mark === true && { mark: true }) } : null;
    case 'state':
      return { type: 'state' };
    case 'hello':
      return { type: 'hello' };
    case 'hide':
      return { type: 'hide' };
    case 'pos':
      return isFiniteNumber(o.x) && isFiniteNumber(o.y) ? { type: 'pos', x: o.x, y: o.y } : null;
    case 'open':
      if (o.page === undefined) return { type: 'open' };
      return o.page === 'options' ? { type: 'open', page: 'options' } : null;
    default:
      return null;
  }
}