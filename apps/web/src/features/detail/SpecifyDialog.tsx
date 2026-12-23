import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { fullWake, inHowLong, wakeError } from './snooze';

const pad = (n: number) => String(n).padStart(2, '0');
// The time a failed try picked, else tomorrow 9:00, in the browser's own time.
function start(at?: Date) {
  const d = at ?? new Date(new Date().setDate(new Date().getDate() + 1));
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: at ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : '09:00' };
}

/** "Pick a date and time…": a date and a time in the browser's zone. A time that is not after now, or is over a year out, shows why and disables Snooze. */
export function SpecifyDialog({ company, initial, onSnooze, onCancel, onCloseAutoFocus }: { company: string; initial?: Date; onSnooze: (until: Date) => void; onCancel: () => void; onCloseAutoFocus?: (e: Event) => void }) {
  const [{ date, time }, set] = useState(() => start(initial));
  // Empty or half-typed inputs read as an invalid date (never the epoch): `${date}T${time}` is local time.
  const until = new Date(`${date}T${time}`);
  // The clock is state: validity and "in N min" are read from it, so a dialog left open goes stale no longer than a tick; Snooze re-reads it.
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const err = wakeError(until, now);
  return (
    <Dialog open onOpenChange={(o) => !o && onCancel()}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader><DialogTitle>Snooze {company} until</DialogTitle></DialogHeader>
        {/* A form, so Enter in a field snoozes (the same check as the button: a past or too-far time does not submit). */}
        <form id="snooze-form" className="contents" onSubmit={(e) => { e.preventDefault(); const t = Date.now(); setNow(t); if (!wakeError(until, t)) onSnooze(until); }}>
        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-1.5"><Label htmlFor="snooze-date">Date</Label><Input id="snooze-date" type="date" value={date} onChange={(e) => set({ date: e.target.value, time })} aria-invalid={!!err} /></div>
          <div className="grid gap-1.5"><Label htmlFor="snooze-time">Time</Label><Input id="snooze-time" type="time" value={time} onChange={(e) => set({ date, time: e.target.value })} aria-invalid={!!err} /></div>
        </div>
        </form>
        {err ? <p role="alert" className="text-sm text-lo">{err}</p> : <p className="text-sm text-muted-foreground">Wakes {fullWake(until)} ({inHowLong(until, now)})</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>Cancel</Button>
          <Button type="submit" form="snooze-form" disabled={!!err}>Snooze</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
