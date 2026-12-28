// The rule list as it crosses into storage: the fetched entries that pass the shared safety gate.
//
// `compileRules` cannot be the stored form - it returns compiled URLPatterns, which chrome.storage.local cannot
// hold - so the worker applies the same `isSafeRule` gate per entry and keeps the storable `{ id, pattern }`.
// The content script compiles what it reads back (Task 7); nothing else crosses the boundary.
import { isSafeRule } from '@jh/shared';
import { asFound, asPairing, fetchRulesWith, isDesktop, type FetchLike, type Found, type RulesSource } from './send';

export type StoredRule = { id: string; pattern: URLPatternInit };

export function acceptRules(raw: unknown): StoredRule[] {
  if (!Array.isArray(raw)) return [];
  const out: StoredRule[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { id, pattern } = entry as { id?: unknown; pattern?: unknown };
    if (typeof id !== 'string' || id === '') continue;
    if (typeof pattern !== 'object' || pattern === null) continue;
    // isSafeRule also rejects anything that throws in `new URLPattern`, so a malformed pattern cannot reach
    // the content script's matcher (invariant 5).
    if (!isSafeRule(pattern as URLPatternInit)) continue;
    out.push({ id, pattern: pattern as URLPatternInit });
  }
  return out;
}

/**
 * Whether rules fetched with `used` belong to the app in use now: in desktop mode the same pairing key (the port may
 * have moved), else a keyless fetch of the stored address.
 */
async function isCurrent(used: RulesSource): Promise<boolean> {
  const { address, pairing } = (await chrome.storage.local.get(['address', 'pairing'])) as { address?: unknown; pairing?: unknown };
  return isDesktop({ address, pairing }) ? asPairing(pairing)?.key === used.key : used.key === null && address === used.origin;
}

/**
 * Stores fetched rules only while `used` is still current. A fetch can outlive a newer save of another address or
 * pairing code, and its late rules would otherwise replace that one's. Returns whether it stored.
 *
 * Storage has no compare-and-set, so a save can still land between the check and the write. The check runs again
 * after the write, and a change takes the rules back out (measured: rvE2's fake storage stored A's rules under B). That
 * removal can take a newer fetch's rules with it, so it also clears the retry stamp: the next `state` request then
 * refetches at once instead of waiting 5 minutes (measured: fx-review/fx-e-sched2.log, 199 of 18,984 schedules).
 */
export async function storeRulesIfCurrent(used: RulesSource, rules: StoredRule[]): Promise<boolean> {
  if (!(await isCurrent(used))) return false;
  await chrome.storage.local.set({ rules, rulesAt: Date.now() });
  if (await isCurrent(used)) return true;
  await chrome.storage.local.remove(['rules', 'rulesAt', 'rulesTriedAt']);
  return false;
}

/**
 * Records where discovery found the app, only while its key is still the paired one: a slow request with an old code
 * must not overwrite the hint stored for a newer one.
 */
export async function storeFound(found: Found): Promise<void> {
  const { pairing } = (await chrome.storage.local.get('pairing')) as { pairing?: unknown };
  // ponytail: check then write, no compare-and-set. A code saved in between leaves a hint for the old key, which
  // contactPort ignores, so it costs one rediscovery.
  if (asPairing(pairing)?.key === found.key) await chrome.storage.local.set({ found });
}

/** Fetches the rules from the app in use and stores them if it still is; null when nothing was stored. */
export async function refreshFrom(f: FetchLike = fetch, onFound?: (found: Found) => void): Promise<StoredRule[] | null> {
  const { address, pairing, found } = (await chrome.storage.local.get(['address', 'pairing', 'found'])) as { address?: unknown; pairing?: unknown; found?: unknown };
  if (typeof address !== 'string') return null; // fetchRulesWith refuses ''
  const r = await fetchRulesWith({ address, pairing: asPairing(pairing), found: asFound(found) }, f);
  if (r.found) {
    onFound?.(r.found);
    await storeFound(r.found); // the only write discovery causes
  }
  const accepted = acceptRules(r.rules);
  if (accepted.length === 0) return null;
  return (await storeRulesIfCurrent(r.used, accepted)) ? accepted : null;
}
