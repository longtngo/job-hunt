import { useEffect, useReducer, useRef } from 'react';
import { lineOf, type WordingChange } from '@jh/shared';
import { hold, useDrafts } from '@/lib/drafts';
import type { FigureTyped } from './FigureQuestion';

/** What the review window holds that the record does not, in the app's drafts: it stays through a phone switch, and after the
 * window closes. A line's editor (`typed`: the person has typed in it) or a term's + form (`job`, `note`; `restored`: the note
 * Undo of + put back, not typed or sent since). */
type Draft = { text?: string; typed?: boolean; job?: string; note?: string; skill?: string; restored?: boolean } & FigureTyped;

/** A line's editor by its change, or by `@` and the line id where it was opened in the text. */
export const inText = (id: string) => id.startsWith('@');
export const lineEditor = (lineId: string) => `@${lineId}`;
const lineKeys = (source: string) => `review:${source}:line:`;
const termKeys = (source: string) => `review:${source}:term:`;
/** Whether `source`'s window holds typed words that are not sent: on a line, or in a + form. */
export const hasWords = (drafts: Map<string, unknown>, source: string) => [...drafts].some(([k, v]) => {
  const d = v as Draft;
  return k.startsWith(lineKeys(source)) ? !!d.typed : k.startsWith(termKeys(source)) && !d.restored && !!d.note?.trim();
});

/** Words of the person's that are not in the record. `held`: the draft still has the line they were typed on. */
export type Words = { key: string; text: string } & ({ term: string; id?: undefined; held?: undefined } | { term?: undefined; id: string; held: boolean });

/** `source`: whose window, part of every key (J16). */
export function useWordingDrafts(source: string, changes: WordingChange[], lines: ReadonlyMap<string, string>) {
  const LINE = lineKeys(source), TERM = termKeys(source);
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

  /** What an editor's line prints now; undefined once the draft has it no more. */
  const current = (id: string) => {
    const lineId = inText(id) ? id.slice(1) : null;
    const c = changes.find((x) => (lineId === null ? x.id === id : x.lineId === lineId));
    return c ? lineOf(c) : lineId === null ? undefined : lines.get(lineId);
  };
  const editors = () => [...drafts.keys()].flatMap((key) => (key.startsWith(LINE) ? [key.slice(LINE.length)] : []));

  // An editor nothing was typed in follows its line.
  useEffect(() => {
    for (const id of editors()) {
      const mine = drafts.get(LINE + id)!;
      const now = current(id);
      if (!mine.typed && now !== undefined && mine.text !== now) keep(LINE + id, { text: now }, false);
    }
  }, [changes, lines]);

  /** The one list of typed words: Approve, Back, the phone switch and the gone-line block all read it. */
  const words = (): Words[] => [...drafts].flatMap(([key, v]): Words[] => {
    if (key.startsWith(TERM)) return !v.restored && v.note?.trim() ? [{ key, term: key.slice(TERM.length), text: v.note }] : [];
    if (!key.startsWith(LINE) || !v.typed) return [];
    const id = key.slice(LINE.length);
    const now = current(id);
    // What the line prints is no news; of a line that is gone, everything typed is.
    return v.text!.trim() !== (now ?? '') ? [{ key, id, held: now !== undefined, text: v.text! }] : [];
  });

  return {
    lineKey: (id: string) => LINE + id,
    termKey: (term: string) => TERM + term,
    /** What is typed on a change's question about a figure. */
    askKey: (id: string) => `review:${source}:ask:${id}`,
    get: (key: string) => drafts.get(key),
    keep,
    drop,
    words,
    current,
    editors,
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
