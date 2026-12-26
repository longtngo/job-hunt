import type { AdapterEntry } from '@jh/shared';

/** The fixed adapter execution order (design: failure handling). `simplify.jobs` is appended by the runner only while its cached probe verdict is positive.
 * readonly (m13): consumers that mutate must copy - the runner does, so a phase can never reorder the shared constant. */
export const ADAPTER_ORDER: readonly string[] = ['linkedin.com', 'greenhouse.io', 'remoteok.com', 'dice.com', 'builtin.com', 'weworkremotely.com', 'jobicy.com'];

/** Lowercase, strip scheme, strip path/?/#, strip leading 'www.'. Used to match user-selected sites against adapter domains; anything odd survives as-is and simply matches nothing (the safe side: the site falls to the AI prompt). */
export function normalizeSite(entry: string): string {
  return entry
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .split(/[/?#]/, 1)[0]!
    .replace(/^www\./, '');
}

/**
 * The AI prompt's site list and the skip decision (design: AI skip rule). Empty sites -> the AI always runs.
 * A site goes back to the prompt unless it matched an adapter AND that adapter's entry this run is `ok`
 * (matched but no entry - the adapter never ran - falls to the prompt: the safe side).
 */
export function aiSitesAndSkip(sites: string[], entries: AdapterEntry[], adapterDomains: string[]): { sites: string[]; skipAi: boolean } {
  if (sites.length === 0) return { sites: [], skipAi: false };
  const adapters = new Set(adapterDomains.map(normalizeSite));
  const byDomain = new Map(entries.map((e) => [normalizeSite(e.domain), e])); // m14: the entry side normalizes like every other side
  const prompt: string[] = [];
  let skipAi = true; // sites is non-empty: skipAi stays true only if every site is covered by an ok entry
  for (const raw of sites) {
    const site = normalizeSite(raw);
    const entry = byDomain.get(site);
    if (adapters.has(site) && entry?.outcome === 'ok') continue;
    prompt.push(site);
    skipAi = false;
  }
  return { sites: prompt, skipAi };
}
