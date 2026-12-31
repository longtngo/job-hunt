import { useEffect, useReducer, useRef } from 'react';
import { lineOf, type WordingChange } from '@jh/shared';
import { hold, useDrafts } from '@/lib/drafts';

/** What the review window holds that the record does not, in the app's drafts: it stays through a phone switch, and after the
 * window closes. A line's editor (`typed`: the person has typed in it) or a term's + form (`job`, `note`; `restored`: the note
 * Undo of + put back, not typed or sent since). */
type Draft = { text?: string; typed?: boolean; job?: string; note?: string; restored?: boolean };
export const LINE = 'wording:line:';
export const TERM = 'wording:term:';

/** Words of the person's that are not in the record. `change`: the line they were typed on, while the draft still holds it. */
export type Words = { key: string; text: string } & ({ term: string; id?: undefined; change?: undefined } | { term?: undefined; id: string; change?: WordingChange });

export function useWordingDrafts(changes: WordingChange[]) {
  const drafts = useDrafts<Draft>();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  // Why each one's last save was refused, until it is typed in again.
  const fails = useRef(new Map<string, string>());

  const keep = (key: string, value: Draft, unsent: boolean) => {
    hold(drafts, key, value, unsent);
    redraw();
  };
  const drop = (key: string) => {
    drafts.delete(key);
    fails.current.delete(key);
    redraw();
  };

  // An editor nothing was typed in follows its line.
  useEffect(() => {
    for (const c of changes) {
      const mine = drafts.get(LINE + c.id);
      if (mine && !mine.typed && mine.text !== lineOf(c)) keep(LINE + c.id, { text: lineOf(c) }, false);
    }
  }, [changes]);

  /** The one list of typed words: Approve, Back, the phone switch and the gone-line block all read it. */
  const words = (): Words[] => [...drafts].flatMap(([key, v]): Words[] => {
    if (key.startsWith(TERM)) return !v.restored && v.note?.trim() ? [{ key, term: key.slice(TERM.length), text: v.note }] : [];
    if (!key.startsWith(LINE) || !v.typed) return [];
    const id = key.slice(LINE.length);
    const change = changes.find((c) => c.id === id);
    // What the line prints is no news; of a line that is gone, everything typed is.
    return v.text!.trim() !== (change ? lineOf(change) : '') ? [{ key, id, change, text: v.text! }] : [];
  });

  return {
    get: (key: string) => drafts.get(key),
    keep,
    drop,
    words,
    error: (key: string) => fails.current.get(key),
    /** Kept only while the draft is: one cancelled says nothing to the next. */
    fail: (key: string, why: string) => {
      if (drafts.has(key)) fails.current.set(key, why);
      redraw();
    },
    /** Typing clears what was refused. */
    type: (key: string, value: Draft, unsent: boolean) => {
      fails.current.delete(key);
      keep(key, value, unsent);
    },
  };
}
