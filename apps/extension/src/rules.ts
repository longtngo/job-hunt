// The rule list as it crosses into storage: the fetched entries that pass the shared safety gate.
//
// `compileRules` cannot be the stored form - it returns compiled URLPatterns, which chrome.storage.local cannot
// hold - so the worker applies the same `isSafeRule` gate per entry and keeps the storable `{ id, pattern }`.
// The content script compiles what it reads back (Task 7); nothing else crosses the boundary.
import { isSafeRule } from '@jh/shared';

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
 * Stores fetched rules only while the stored address is still the one they were fetched from. A fetch can outlive a
 * newer save of another address, and its late rules would otherwise replace that address's. Returns whether it stored.
 *
 * Storage has no compare-and-set, so a save can still land between the check and the write. The address is read again
 * after the write, and a change takes the rules back out (measured: rvE2's fake storage stored A's rules under B). That
 * removal can take a newer fetch's rules with it, so it also clears the retry stamp: the next `state` request then
 * refetches at once instead of waiting 5 minutes (measured: fx-review/fx-e-sched2.log, 199 of 18,984 schedules).
 */
export async function storeRulesIfCurrent(origin: string, rules: StoredRule[]): Promise<boolean> {
  const addressNow = async () => ((await chrome.storage.local.get('address')) as { address?: unknown }).address;
  if ((await addressNow()) !== origin) return false;
  await chrome.storage.local.set({ rules, rulesAt: Date.now() });
  if ((await addressNow()) === origin) return true;
  await chrome.storage.local.remove(['rules', 'rulesAt', 'rulesTriedAt']);
  return false;
}
