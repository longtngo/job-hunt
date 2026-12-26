import { AlarmClockIcon, ChevronDownIcon } from 'lucide-react';
import { justOpened } from '@/lib/too-soon';
import { useRef, useState, type ReactNode, type Ref } from 'react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { shortWake, snoozeChoices, snoozeLabel, type SnoozeKey, type TimedKey } from './snooze';

export type TriggerProps = { ref?: Ref<HTMLButtonElement>; onClick?: () => void; 'aria-haspopup'?: 'dialog'; 'aria-expanded'?: boolean };

/** A time as the screen shows it (3d) and as it is spoken (3 days). */
export const ShortTime = ({ k }: { k: TimedKey }) => <><span aria-hidden="true">{k}</span><span className="sr-only">{snoozeLabel(k)}</span></>;

/** The time menu: "Snooze <company> for" with the five choices and their wake times, then "Pick a date and time…". A dropdown, or a bottom sheet on a
 * phone. `trigger` is the button that opens it (given props for the phone, whose sheet has no Radix trigger; the dropdown wires its own). The choice
 * is handed back as a key, so the caller computes its time when it is chosen. The Board's drop opens it at once (`defaultOpen`) and is told when it
 * closed with no choice (`onCancel`: Escape, or a click outside). */
export function SnoozeMenu({ company, trigger, onPick, onSpecify, defaultOpen = false, onCancel }: { company: string; trigger: (p: TriggerProps) => ReactNode; onPick: (key: SnoozeKey) => void; onSpecify: () => void; defaultOpen?: boolean; onCancel?: () => void }) {
  const phone = useCompact();
  // Open state is ours for both forms: opening re-renders, so the times are worked out when the menu opens, not when the panel was drawn.
  const [open, setOpenState] = useState(defaultOpen);
  const chose = useRef(false);
  const setOpen = (o: boolean) => { setOpenState(o); if (!o && !chose.current) onCancel?.(); chose.current = false; };
  const picked = (f: () => void) => () => { chose.current = true; f(); };
  const opener = useRef<HTMLButtonElement>(null);
  const caption = `Snooze ${company} for`;
  const now = Date.now();
  const choices = snoozeChoices(now);
  if (!phone) {
    return (
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>{trigger({})}</DropdownMenuTrigger>
        {/* Named by its caption, not by the button that opened it: the Board's trigger is a nameless span, and Radix points the menu at it. */}
        <DropdownMenuContent align="end" className="min-w-56" aria-label={caption} aria-labelledby={undefined}>
          <DropdownMenuLabel>{caption}</DropdownMenuLabel>
          {choices.map((c) => (
            <DropdownMenuItem key={c.key} className="min-h-9" onSelect={picked(() => onPick(c.key))}><ShortTime k={c.key} /><span className="ml-auto text-xs text-muted-foreground">{shortWake(c.until, now)}</span></DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={picked(onSpecify)}>Pick a date and time…</DropdownMenuItem>
          <DropdownMenuItem onSelect={picked(() => onPick('forever'))}>Until I bring it back</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  const done = (f: () => void) => () => { chose.current = true; setOpen(false); f(); };
  return (
    <>
      {trigger({ ref: opener, onClick: () => setOpen(true), 'aria-haspopup': 'dialog', 'aria-expanded': open })}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" showCloseButton={false} aria-describedby={undefined} className="max-h-dvh gap-1 overflow-y-auto p-3" onCloseAutoFocus={(e) => { e.preventDefault(); opener.current?.focus(); }}>
          <SheetTitle className="px-2 py-1.5 text-xs font-normal text-muted-foreground">{caption}</SheetTitle>
          {choices.map((c) => (
            <Button key={c.key} ref={justOpened} variant="ghost" className="min-h-11 justify-start" onClick={done(() => onPick(c.key))}><ShortTime k={c.key} /><span className="ml-auto text-xs text-muted-foreground">{shortWake(c.until, now)}</span></Button>
          ))}
          <Button ref={justOpened} variant="ghost" className="min-h-11 justify-start border-t" onClick={done(onSpecify)}>Pick a date and time…</Button>
          <Button ref={justOpened} variant="ghost" className="min-h-11 justify-start" onClick={done(() => onPick('forever'))}>Until I bring it back</Button>
        </SheetContent>
      </Sheet>
    </>
  );
}

/** The split snooze control: a clock button that snoozes for the last-used time, and a chevron that opens the time menu. The title and
 * name say for how long. `labelled` adds the word and the short time (the job's action bar, where the word goes under 700 px).
 * `data-snooze-from` marks the two parts for the caller's refocus. */
export function SnoozeSplit({ company, last, onPick, onSpecify, labelled = false }: { company: string; last: TimedKey; onPick: (key: SnoozeKey) => void; onSpecify: () => void; labelled?: boolean }) {
  const size = labelled ? 'h-9' : 'max-sm:min-h-10';
  return (
    <span role="group" aria-label="Snooze" className="inline-flex gap-px">
      <Button variant="outline" size={labelled ? 'default' : 'icon-sm'} className={cn('rounded-r-none', size)} title={`Snooze · ${snoozeLabel(last)}`} aria-label={`Snooze for ${snoozeLabel(last)}`} data-snooze-from="main" data-act={labelled ? 'delay' : undefined} onClick={() => onPick(last)}>
        <AlarmClockIcon />{labelled && <><span className="@max-[700px]:hidden">Snooze</span><span className="text-muted-foreground">{last}</span></>}
      </Button>
      <SnoozeMenu company={company} onPick={onPick} onSpecify={onSpecify} trigger={(p) => <Button variant="outline" size={labelled ? 'icon-lg' : 'icon-sm'} className={cn('rounded-l-none', size)} aria-label="Choose snooze time" title="Snooze for another time" data-snooze-from="chevron" data-key="s" {...p}><ChevronDownIcon /></Button>} />
    </span>
  );
}
