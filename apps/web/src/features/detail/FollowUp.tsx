import { useEffect, useRef, useState } from 'react';
import { addDays, localDay, MAX_DAY, MIN_DAY, type JobDetail } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { usePatchJob } from '@/api/hooks';
import { dayLabel } from '@/lib/follow-up';

const QUICK = [['+3 days', 3], ['+1 week', 7], ['+2 weeks', 14]] as const;

/** Saved when the field is left, or when the panel closes with an edit not yet saved. */
function Reason({ id, initial }: { id: number; initial: string }) {
  const [text, setText] = useState(initial);
  const patch = usePatchJob();
  const dirty = useRef<string | null>(null);
  const save = useRef(() => undefined as void);
  save.current = () => { if (dirty.current !== null) patch.mutate({ id, followUpReason: dirty.current }); dirty.current = null; };
  useEffect(() => () => save.current(), []);
  return (
    <Input
      aria-label="Reason" maxLength={120} value={text} placeholder="Why follow up? (optional)" className="h-8 sm:max-w-xs"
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
      type="date" aria-label="Follow-up date" className="h-8 w-auto" min={MIN_DAY} max={MAX_DAY} value={value}
      onChange={(e) => { setValue(e.target.value); if (!typing.current) save(e.target.value); }}
      onPointerDown={() => { typing.current = false; }}
      onBlur={() => { typing.current = false; save(value, true); }}
      onKeyDown={(e) => { if (e.key === 'Enter') save(value, true); else if (e.key !== 'Tab') typing.current = true; }}
    />
  );
}

/** The job's follow-up day: set by date or a quick button (counted from the browser's today), cleared, and a short reason. Up next leaves
 * out Done and archived jobs, so there the row only shows a follow-up the job already has, read-only, with Clear follow-up. */
export function FollowUp({ d }: { d: JobDetail }) {
  const patch = usePatchJob();
  const set = (followUpOn: string | null) => patch.mutate({ id: d.id, followUpOn });
  const off = d.archived ? 'archived' : d.status === 'done' ? 'Done' : null;
  if (off && !d.followUpOn) return null;
  // The reason belongs to the date (the API drops it with the date), so the button names the whole follow-up.
  const clear = (then: HTMLElement | null | undefined) => { then?.focus(); set(null); };
  return (
    <div role="group" aria-label="Follow up" className="flex flex-wrap items-center gap-1.5 border-b px-5 py-2.5 text-[13px] max-sm:[&_button]:min-h-10">
      <span className="mr-1 font-medium">{d.followUpOn ? `Follow up on ${dayLabel(d.followUpOn)}` : 'No follow-up set'}</span>
      {off ? (
        <>
          {d.followUpReason && <span>{d.followUpReason}</span>}
          <span className="text-muted-foreground">Not in Up next while {off}.</span>
          {/* The row goes once cleared: focus moves to the first action below it. */}
          <Button size="sm" variant="ghost" onClick={(e) => clear(e.currentTarget.parentElement?.nextElementSibling?.querySelector<HTMLElement>('a, button'))}>Clear follow-up</Button>
        </>
      ) : (
        <>
          <DateField saved={d.followUpOn} onSave={(day) => patch.mutateAsync({ id: d.id, followUpOn: day })} />
          {QUICK.map(([label, n]) => <Button key={label} size="sm" variant="outline" onClick={() => set(addDays(localDay(), n))}>{label}</Button>)}
          {/* Clear goes once saved: focus moves to the date first. */}
          {d.followUpOn && <Button size="sm" variant="ghost" onClick={(e) => clear(e.currentTarget.parentElement?.querySelector<HTMLElement>('input[type="date"]'))}>Clear follow-up</Button>}
          {d.followUpOn && <Reason id={d.id} initial={d.followUpReason ?? ''} />}
        </>
      )}
    </div>
  );
}
