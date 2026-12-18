import { safeJson } from './utils';

// Sections or columns the user folded or opened by hand, remembered on this device under `key`: { [id]: folded }. undefined = never touched.
const folds = (key: string) => { const m = safeJson(localStorage.getItem(key)); return m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : {}; };

export function readFold(key: string, id: string): boolean | undefined {
  try { const v = folds(key)[id]; return typeof v === 'boolean' ? v : undefined; } catch { return undefined; /* storage unavailable */ }
}

export function saveFold(key: string, id: string, folded: boolean) {
  try { localStorage.setItem(key, JSON.stringify({ ...folds(key), [id]: folded })); } catch { /* storage unavailable: the fold just does not persist */ }
}
