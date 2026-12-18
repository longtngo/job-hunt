// The app address, checked once where it is entered and again wherever it is used.
// An empty address is allowed and means "not set up"; everything else must be an https origin, or http on
// localhost or 127.0.0.1 (a dev server). The URL parser does the normalising: `http://0x7f.1` becomes
// `http://127.0.0.1`, and `http://localhost@evil.com` has hostname `evil.com`, so the userinfo trick fails.
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1']);

/**
 * The address field's initial value (ui-spec "Options page"). It is never stored: a stored default would make
 * every install-time rules fetch a request to this host, so nothing reaches it unless the user presses Test
 * or edits the field and saves it (invariant 7). A dev server is `http://localhost:4200`.
 */
export const DEFAULT_ADDRESS = 'https://long-aorus-5-se.tailb9450f.ts.net:4200';

export type OriginResult = { ok: true; origin: string } | { ok: false };

export function normalizeOrigin(input: string): OriginResult {
  if (input === '') return { ok: true, origin: '' }; // `new URL('')` throws, so this is checked first
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false };
  }
  if (url.protocol === 'https:') return { ok: true, origin: url.origin };
  if (url.protocol === 'http:' && LOCAL_HOSTNAMES.has(url.hostname)) return { ok: true, origin: url.origin };
  return { ok: false };
}