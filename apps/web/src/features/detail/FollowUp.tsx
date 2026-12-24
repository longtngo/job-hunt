import { useEffect, useRef, useState } from 'react';
import { toast } from '@/lib/messages';
import { addDays, localDay, MAX_DAY, MIN_DAY, type JobSummary } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { stillSo, usePatchJob } from '@/api/hooks';
import { dayLabel } from '@/lib/follow-up';
import { jobAndTitle, jobInSentence } from '@/lib/format';
import { afterGone, focusAfterUndo } from '@/lib/return-focus';
import type { Item } from './ActionMenu';
import { jobControl, jobPanel } from './job-control';

/** What the follow-up controls need of a job: the job's view has its detail, an Inbox row its summary. */
type FollowJob = Pick<JobSummary, 'id' | 'company' | 'companySource' | 'via' | 'url' | 'title' | 'followUpOn' | 'followUpReason'>;
const QUICK = [['3 days', 3], ['1 week', 7], ['2 weeks', 14]] as const;

/** Saved when the field is left, or when the panel closes with an edit not yet saved. */
function Reason({ id, initial, name }: { id: number; initial: string; name: string }) {
  const [text, setText] = useState(initial);
  const patch = usePatchJob();
  const putBack = usePatchJob({ silent: true });
  const dirty = useRef<string | null>(null);
  const saved = useRef(initial);
  const save = useRef(() => undefined as void);
  // Its own message and Undo: what was there before comes back, the day stays.
  save.current = () => {
    const next = dirty.current?.trim();
    dirty.current = null;
    const old = saved.current;
    if (next === undefined || next === old) return;
    saved.current = next;
    void patch.mutateAsync({ id, followUpReason: next }).then(
      () => toast(next ? 'Follow-up reason saved.' : 'The follow-up reason is removed.', { undo: {
        said: `The follow-up reason for ${name} is as it was.`, failed: `Couldn't undo the follow-up reason for ${name}.`,
        run: () => stillSo(id, (now) => (now.followUpReason ?? '') === next).then(() => putBack.mutateAsync({ id, followUpReason: old })),
      } }),
      () => { saved.current = old; }, // the MutationCache says why
    );
  };
  useEffect(() => () => save.current(), []);
  return (
    <Input
      aria-label="Reason" maxLength={120} value={text} placeholder="Why follow up? (optional)" className="h-9 max-sm:h-11"
      onChange={(e) => { setText(e.target.value); dirty.current = e.target.value; }} onBlur={() => save.current()}
    />
  );
}

/** A day picked from the calendar saves at once; a day typed in the field saves when the field is left or on Enter, never on each keystroke: a year
 * typed digit by digit passes through 0002, 0020 and 0202, and a day through 1 before 12. A change with no key pressed in the field is a pick.
 * A new saved day replaces what is shown, without remounting the input (which would drop focus after Enter). */
function DateField({ saved, onSave }: { saved: string | null; onSave: (day: string) => Promise<unknown> }) {
  const [value, setValue] = useState(saved ?? '');
  const [shown, setShown] = useState(saved);
  const [sent, setSent] = useState(saved);
  if (saved !== shown) {
    setShown(saved);
    setSent(saved);
    setValue(saved ?? '');
  }
  // An empty or half-typed date has nothing to save, and a day already sent (or saved) is not sent again.
  const typing = useRef(false);
  // A failed save is sent again on the next Enter or blur; a typed day outside the range goes back to the saved one.
  const save = (v = value, left = false) => {
    if (v && (v < MIN_DAY || v > MAX_DAY)) { if (left) setValue(saved ?? ''); return; }
    if (v && v !== sent) { setSent(v); onSave(v).catch(() => setSent((cur) => (cur === v ? null : cur))); }
  };
  return (
    <Input
      type="date" aria-label="Follow-up date" className="h-9 w-auto max-sm:h-11" min={MIN_DAY} max={MAX_DAY} value={value}
      onChange={(e) => { setValue(e.target.value); if (!typing.current) save(e.target.value); }}
      onPointerDown={() => { typing.current = false; }}
      onBlur={() => { typing.current = false; save(value, true); }}
      onKeyDown={(e) => { if (e.key === 'Enter') save(value, true); else if (e.key !== 'Tab') typing.current = true; }}
    />
  );
}

/** A day picked (a menu, a bar button or the date box): saved at once, with a message that undoes it (the day and the reason as they were).
 * Clearing the day drops the reason (the API). mutateAsync: Undo runs after the job's view has moved on. Errors toast from the MutationCache. */
/** `fromRow`: asked from the job's row, so its Undo goes back there and not to the job on screen. */
export function useFollowUp(d: FollowJob, fromRow = false) {
  const patch = usePatchJob();
  const putBack = usePatchJob({ silent: true }); // a refused Undo is said by the message itself
  // `set`: what this save left, so a date or reason changed since is not written over.
  const undo = (set: { followUpOn: string | null; followUpReason: string | null }) => {
    const back = stillSo(d.id, (now) => now.followUpOn === set.followUpOn && now.followUpReason === set.followUpReason)
      .then(() => putBack.mutateAsync({ id: d.id, followUpOn: d.followUpOn, ...(d.followUpOn && { followUpReason: d.followUpReason ?? '' }) }));
    // Focus goes to this job's own control or row. With another job on screen and no row of this one, it stays where it is.
    const own = () => !fromRow && !!document.querySelector(`[data-job-view="${d.id}"]`);
    const row = () => document.querySelector<HTMLElement>(`[role="tabpanel"][data-state="active"] article[data-job-id="${d.id}"]`);
    focusAfterUndo(() => (own() ? jobControl('[data-act="bell"]', '[data-act="delay"]', '[data-act="more"]') : null) ?? row(), back, jobPanel);
    return back;
  };
  /** Rejects when the save was refused, so the date box sends the same day again. */
  const save = (followUpOn: string | null) => {
    const row = fromRow ? document.querySelector(`article[data-job-id="${d.id}"] [data-act="bell"]`)?.closest('article') : null;
    return patch.mutateAsync({ id: d.id, followUpOn }).then(() => {
    // A row that stays but is no longer due loses its bell, and with it focus: to the row.
    if (row) afterGone(() => !row.querySelector('[data-act="bell"]'), () => row.focus(), () => false);
    const set = { followUpOn, followUpReason: followUpOn ? d.followUpReason : null };
    toast(followUpOn ? `Follow up with ${jobInSentence(d)} on ${dayLabel(followUpOn)}.` : `No follow-up for ${jobAndTitle(d)}.`, { id: `follow-${d.id}`,
      undo: { said: `The follow-up with ${jobInSentence(d)} is as it was.`, failed: `Couldn't undo the follow-up with ${jobInSentence(d)}.`, run: () => undo(set) } });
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

/** A day of your own and the reason: the day saves as it is picked, the reason when left or on close. */
export function FollowUpDialog({ d, focus, onSave, onClose, onCloseAutoFocus }: { d: FollowJob; focus: 'date' | 'reason'; onSave: (day: string) => Promise<unknown>; onClose: () => void; onCloseAutoFocus?: (e: Event) => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent aria-describedby={undefined} onCloseAutoFocus={onCloseAutoFocus} onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>(focus === 'reason' ? '[aria-label="Reason"]' : 'input[type="date"]')?.focus(); }}>
        <DialogHeader><DialogTitle>Follow up with {jobInSentence(d)}</DialogTitle></DialogHeader>
        <DateField saved={d.followUpOn} onSave={onSave} />
        {d.followUpOn && <Reason id={d.id} initial={d.followUpReason ?? ''} name={jobInSentence(d)} />}
        <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
