// The app address, checked once where it is entered and again wherever it is used.
// An empty address is allowed and means "not set up"; everything else must be an https origin, or http on
// localhost or 127.0.0.1 (a dev server). The URL parser does the normalising: `http://0x7f.1` becomes
// `http://127.0.0.1`, and `http://localhost@evil.com` has hostname `evil.com`, so the userinfo trick fails.
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1']);

/**
 * The address field's initial value (ui-spec "Options page"): empty, which means "not set up". Test then says
 * "Set the app address in Options" and the user pastes the app's address. A saved address always wins, so an
 * existing install keeps its own. A dev server is `http://localhost:4200`.
 */
export const DEFAULT_ADDRESS = '';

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