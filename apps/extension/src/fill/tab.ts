// What runs.ts and sent.ts both need of the browser: storage by tab, turns, and words to a page's own scripts.
import { postingOf, urlKey } from '@jh/shared';
import { asPairing, type Target } from '../send';

export const stored = async <T>(key: string): Promise<T | undefined> => (await chrome.storage.session.get(key))[key] as T | undefined;

/** Runs one at a time, in order, per key: a read-modify-write of storage, or two presses at once, would lose one. */
export function serial<K = number>() {
  const tails = new Map<K, Promise<unknown>>();
  return <T>(key: K, job: () => Promise<T>): Promise<T> => {
    const done = (tails.get(key) ?? Promise.resolve()).then(job);
    tails.set(key, done.catch(() => undefined));
    return done;
  };
}

export async function targetOf(): Promise<Target> {
  const { address, pairing } = await chrome.storage.local.get(['address', 'pairing']);
  return { address: typeof address === 'string' ? address : '', pairing: asPairing(pairing) };
}

/** Which job an address shows, as the app keys it: a hash can be all that tells two apart. */
export const pageOf = (url: string) => {
  const posting = postingOf(url);
  const key = posting?.id ? undefined : urlKey(url);
  return posting?.id ? `${posting.vendor} ${posting.board} ${posting.id}` : key && 'key' in key ? key.key : url;
};
