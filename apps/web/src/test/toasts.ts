import { vi } from 'vitest';
import type { Options } from '@/lib/messages';

/** What the pages said, for a spec that asks what was said rather than what shows:
 * `vi.mock('@/lib/messages', async (orig) => (await import('…/test/toasts')).recorded(orig))`. Messages still show and Undo still runs. */
type Said = { title: string; action?: { label: string; onClick: () => void } };
const history: Said[] = [];
export const spoken = { getHistory: () => [...history] };

export async function recorded(orig: () => Promise<unknown>) {
  const m = (await orig()) as typeof import('@/lib/messages');
  const note = (spy: ReturnType<typeof vi.fn>, title: string, o: Options) =>
    history.push({ title, action: o.undo ? { label: 'Undo', onClick: () => void o.undo!.run().catch(() => undefined) } : o.action });
  const make = (show: (title: string, o?: Options) => void, after: () => { ok: ReturnType<typeof vi.fn>; bad: ReturnType<typeof vi.fn> }) => {
    const spy = vi.fn((title: string, o: Options = {}) => {
      const u = o.undo;
      // What the Undo then says is the message's own, so it is noted here, as a call of its own.
      if (u && !(u as { noted?: boolean }).noted) {
        (u as { noted?: boolean }).noted = true;
        const run = u.run;
        u.run = () => run().then(
          (v) => { const text = typeof v === 'string' ? v : u.said; after().ok.mock.calls.push([text]); history.push({ title: text }); return v; },
          (e: Error) => { const text = `${u.failed} ${e.message}`; after().bad.mock.calls.push([text]); note(after().bad, text, { undo: u }); throw e; },
        );
      }
      note(spy, title, o);
      show(title, o);
    });
    return spy;
  };
  const spies = () => ({ ok, bad: (ok as unknown as { error: typeof bad }).error });
  const ok: ReturnType<typeof vi.fn> = make(m.toast, spies);
  const bad: ReturnType<typeof vi.fn> = make(m.toast.error, spies);
  return { ...m, toast: Object.assign(ok, { error: bad, dismiss: m.toast.dismiss }) };
}
