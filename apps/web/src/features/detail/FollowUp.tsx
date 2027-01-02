import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { messageBox, savedElsewhere, saveTaken, sendBox, toast } from '@/lib/messages';
import { addDays, copy, localDay, MAX_DAY, MIN_DAY, type JobSummary } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { stillSo, usePatchJob } from '@/api/hooks';
import { useDraft, useSave } from '@/lib/drafts';
import { dayLabel } from '@/lib/follow-up';
import { jobAndTitle, jobInSentence } from '@/lib/format';
import { afterGone, focusAfterUndo, focusShown, panel } from '@/lib/return-focus';
import type { Item } from './ActionMenu';
import { jobControl, jobPanel } from './job-control';

/** What the follow-up controls need of a job: the job's view has its detail, an Inbox row its summary. */
type FollowJob = Pick<JobSummary, 'id' | 'company' | 'companySource' | 'via' | 'url' | 'title' | 'followUpOn' | 'followUpReason' | 'status'>;
const QUICK = [['3 days', 3], ['1 week', 7], ['2 weeks', 14]] as const;

/** Words from a message still being saved, by job: another day picked meanwhile goes by them. `done`: what is stored once it ends. */
const writing = new Map<number, { reason: string | null; done: Promise<string | null> }>();
/** The open date box hears of a save starting and ending. */
const listeners = new Set<() => void>();
const told = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** A day picked (a menu, a bar button or the date box): saved at once, with a message that undoes it (the day and the reason as they were).
 * A quick day's message holds a box for what to follow up on. Clearing the day drops the reason (the API). mutateAsync: Undo and the box
 * run after the job's view has moved on. Errors toast from the MutationCache.
 * `fromRow`: asked from the job's row, so its Undo goes back there and not to the job on screen.
 * A job drawn as waiting in To decide may have been filtered by the server since: a day or its words set, or undone, say `from` there,
 * so it is taken back first. */
export function useFollowUp(d: FollowJob, fromRow = false) {
  const from = d.status === 'ingested' ? 'ingested' as const : undefined;
  const patch = usePatchJob();
  const silent = usePatchJob({ silent: true }); // a refused Undo or a refused box is said by its own message
  const name = jobInSentence(d);
  const save = (followUpOn: string | null, typed?: string) => {
    const row = fromRow ? document.querySelector(`article[data-job-id="${d.id}"] [data-act="bell"]`)?.closest('article') : null;
    // A row that stays but is no longer due loses its bell at the press, and with it focus: to the row.
    if (row) afterGone(() => !row.querySelector('[data-act="bell"]'), () => row.focus(), () => false);
    // Read at the press: the words may be saved before the day's answer comes.
    const held = writing.get(d.id);
    // Words that are already stored, or will be once the save out ends, are not sent: they are no later save, and a refused one's words
    // stay to be sent again.
    const words = typed === ((held ? held.reason : d.followUpReason) ?? '') ? undefined : typed;
    return patch.mutateAsync({ id: d.id, followUpOn, ...(words !== undefined && { followUpReason: words }), ...(from && { from }) }).then(() => {
      const out = writing.get(d.id) ?? held;
      const stored = out ? out.reason : d.followUpReason;
      // What this save left, so a date or reason changed since is not written over. The box keeps it up to date.
      const set = { followUpOn, followUpReason: followUpOn ? (words === undefined ? stored : words || null) : null };
      if (followUpOn && words === undefined) void out?.done.then((now) => { set.followUpReason = now; });
      const undo = () => {
        const back = Promise.resolve(out?.done)
          .then(() => stillSo(d.id, (now) => now.followUpOn === set.followUpOn && now.followUpReason === set.followUpReason))
          .then(async () => {
            const old = d.followUpOn ? ((out ? await out.done : d.followUpReason) ?? '') : undefined;
            await silent.mutateAsync({ id: d.id, followUpOn: d.followUpOn, ...(old !== undefined && old !== (set.followUpReason ?? '') && { followUpReason: old }), ...(from && { from }) });
          });
        // Focus goes to this job's own heading or row. With another job on screen and no row of this one, it stays where it is.
        const own = () => !fromRow && !!document.querySelector(`[data-job-view="${d.id}"]`);
        const at = () => panel()?.querySelector<HTMLElement>(`article[data-job-id="${d.id}"]`) ?? null;
        // The line button when there (backlog 65): it is the control this undo puts the day back on. The day is stored before the page
        // draws the button, so one that is coming is waited for (a few tries; the page draws within one, measured). A job that draws no
        // button takes the heading, as today.
        let missed = 0;
        focusAfterUndo(() => {
          if (!own()) return at();
          const b = document.querySelector<HTMLElement>(`[data-job-view="${d.id}"] [data-follow-line]`);
          return b ?? (missed++ < 6 ? null : jobControl());
        }, back, jobPanel);
        return back;
      };
      // The words the app itself put there ("I applied") are none of the person's.
      const had = stored && stored !== copy.followUpDefault ? stored : '';
      const write = (reason: string) => {
        const sent = silent.mutateAsync({ id: d.id, followUpReason: reason, ...(from && { from }) });
        // Refused: what is stored then, which an earlier save still out at the press may have changed.
        const mine = { reason: reason || null, done: sent.then(() => reason || null, () => set.followUpReason) };
        writing.set(d.id, mine);
        told();
        // Once it ends, `reason` is what is stored, for a day pressed while it was out.
        void mine.done.then((now) => { mine.reason = now; if (writing.get(d.id) === mine) { writing.delete(d.id); told(); } });
        return sent.then(() => { set.followUpReason = reason || null; });
      };
      const box = followUpOn && typed === undefined ? messageBox({
        words: `follow:${d.id}`, label: 'Follow-up reason', placeholder: 'What to follow up on? (optional)', maxLength: 120, saved: had,
        failed: `Couldn't save the follow-up reason for ${name}.`,
        send: (text) => {
          // What was stored, the app's own words too: its Undo puts exactly that back.
          const before = set.followUpReason ?? '';
          return write(text).then(() => (waits) => toast(text ? 'Follow-up reason saved.' : 'The follow-up reason is removed.', { waits, undo: {
            said: `The follow-up reason for ${name} is as it was.`, failed: `Couldn't undo the follow-up reason for ${name}.`,
            run: () => stillSo(d.id, (now) => (now.followUpReason ?? '') === text).then(() => write(before)),
          } }));
        },
      }) : undefined;
      const said = !followUpOn ? `No follow-up for ${jobAndTitle(d)}.`
        : typed !== undefined && followUpOn === d.followUpOn ? (typed ? 'Follow-up reason saved.' : 'The follow-up reason is removed.')
          : `Follow up with ${name} on ${dayLabel(followUpOn)}.`;
      toast(said, { id: `follow-${d.id}`, box, undo: { said: `The follow-up with ${name} is as it was.`, failed: `Couldn't undo the follow-up with ${name}.`, run: undo } });
    });
  };
  const pick = (on: string | null) => { save(on).catch(() => undefined); };
  return { save, pick, inDays: (n: number) => pick(addDays(localDay(), n)), pending: patch.isPending };
}

/** The follow-up menu: three quick days (counted from the browser's today), a date, the reason once a date is set, and No follow-up. */
export function followItems(d: FollowJob, f: ReturnType<typeof useFollowUp>, open: (focus: 'date' | 'reason') => void): Item[] {
  return [
    ...QUICK.map(([label, n]): Item => ({ label: `In ${label}`, hint: dayLabel(addDays(localDay(), n), false), onSelect: () => f.inDays(n) })),
    { label: 'Pick a date…', onSelect: () => open('date') },
    ...(d.followUpOn ? [{ label: d.followUpReason ? 'Change the reason' : 'Add a reason', onSelect: () => open('reason') }, { sep: true } as const, { label: 'No follow-up', onSelect: () => f.pick(null) }] : []),
  ];
}

/** A day of your own and what to follow up on, saved together by Save. Escape and a click outside keep what was typed for the next time,
 * Cancel throws it away. */
export function FollowUpDialog({ d, focus, onSave, onClose, onCloseAutoFocus }: { d: FollowJob; focus: 'date' | 'reason'; onSave: (day: string, reason: string) => Promise<unknown>; onClose: () => void; onCloseAutoFocus?: (e: Event) => void }) {
  const key = `follow:${d.id}`;
  // An untouched field follows the words being saved: what is stored once they end, and old words are never saved over them.
  const out = useSyncExternalStore(subscribe, () => writing.get(d.id));
  const stored = (out ? out.reason : d.followUpReason) ?? '';
  const { value: { on, reason }, set } = useDraft(key, { on: d.followUpOn ?? '', reason: stored });
  const form = useSave(key, onClose);
  const [missing, setMissing] = useState(false);
  const errId = useId();
  const dateId = useId();
  const textId = useId();
  const drop = () => { form.drop(); onClose(); };
  // Words still in a message go first: what is saved here is the later word.
  useEffect(() => sendBox(false, key), []);
  const saved = useRef(false);
  const send = () => {
    // An empty or half-typed date reads ''. ISO days sort as text.
    if (!on || on < MIN_DAY || on > MAX_DAY) return setMissing(true);
    saveTaken();
    savedElsewhere(key, reason.trim());
    if (on === (d.followUpOn ?? '') && reason.trim() === stored) return drop();
    // Closed by the answer itself: `useSave` alone misses one that lands before it has seen the save go out.
    form.save(() => onSave(on, reason.trim()), () => { saved.current = true; form.drop(); onClose(); });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      {/* Saved by Enter: to the heading, so words typed on press no button. Left without saving: back where the person was. */}
      <DialogContent aria-describedby={undefined} onCloseAutoFocus={(e) => { if (!saved.current) return onCloseAutoFocus?.(e); e.preventDefault(); /* Back to the line button when there (backlog 65), else the heading: words typed on press no button. */ const at = document.querySelector<HTMLElement>(`[data-job-view="${d.id}"] [data-follow-line]`); if (at) at.focus({ preventScroll: true }); else focusShown(); }} onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>(focus === 'reason' ? '[data-follow-text]' : 'input[type="date"]')?.focus(); }}>
        <DialogHeader><DialogTitle>Follow up with {jobInSentence(d)}</DialogTitle></DialogHeader>
        <form noValidate className="grid gap-4" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <div className="grid justify-items-start gap-1.5">
            <Label htmlFor={dateId}>Date</Label>
            <Input id={dateId} type="date" aria-invalid={missing || undefined} aria-describedby={missing ? errId : undefined} className="h-9 w-auto max-sm:h-11 pointer-coarse:h-11 pointer-coarse:text-base" min={MIN_DAY} max={MAX_DAY} value={on} onChange={(e) => { setMissing(false); set('on', e.target.value); }} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={textId}>What to follow up on (optional)</Label>
            <Input id={textId} data-follow-text maxLength={120} value={reason} className="h-9 max-sm:h-11 max-sm:text-base pointer-coarse:h-11 pointer-coarse:text-base" onChange={(e) => set('reason', e.target.value)} />
          </div>
          {missing && <p id={errId} role="alert" className="text-xs text-lo">Pick a date.</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={drop}>Cancel</Button>
            <Button type="submit" disabled={form.busy}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
