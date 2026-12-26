import { useId, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ACTIVITY_KINDS, MIN_DAY, type ActivityKind, type ActivityWho } from '@jh/shared';
import { DropdownMenu as Menu } from 'radix-ui';
import { CheckIcon, ChevronDownIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { DEFAULT_FILTERS, KINDS, isDayInput, range, type ActivityFilters, type Preset } from './logic';

const PRESETS: { key: Exclude<Preset, 'custom'>; label: string }[] = [
  { key: 'today', label: 'Today' }, { key: '7', label: 'Last 7 days' }, { key: '30', label: 'Last 30 days' }, { key: 'month', label: 'This month' }, { key: 'all', label: 'All time' },
];
export const WHO_LABEL: Record<ActivityWho, string> = { you: 'You', app: 'App', ai: 'AI' };
const WHO: { key: 'all' | ActivityWho; label: string }[] = [{ key: 'all', label: 'By anyone' }, { key: 'you', label: 'By you' }, { key: 'app', label: 'By the app' }, { key: 'ai', label: 'By the AI' }];
const GROUPS = [{ key: 'day', label: 'Grouped by day' }, { key: 'job', label: 'Grouped by job' }] as const;
const ROW = 'min-h-9 max-[839px]:min-h-11 [@media(height<480px)]:min-h-11';

const day = (d: string, today: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric' });
export function rangeLabel(f: ActivityFilters, today: string): string {
  if (f.preset !== 'custom') return PRESETS.find((p) => p.key === f.preset)!.label;
  const { from, to } = range(f, today);
  return !from ? `Up to ${day(to, today)}` : from === to ? day(to, today) : `${day(from, today)} to ${day(to, today)}`;
}
const kindLabel = (f: ActivityFilters) => {
  const same = (a: ActivityKind[]) => a.length === f.kinds.length && a.every((k) => f.kinds.includes(k));
  const kinds = same(DEFAULT_FILTERS.kinds) ? 'All but AI work' : same([...ACTIVITY_KINDS]) ? 'All kinds' : !f.kinds.length ? 'No kinds'
    : f.kinds.length === 1 ? KINDS.find((k) => k.kind === f.kinds[0])!.label : `${f.kinds.length} kinds`;
  return f.failedOnly ? `${kinds}, failures only` : kinds;
};

/** A button with a menu; in the phone layout the menu is a bottom sheet, opened on the click (the finger is up by then) over a dimmed page
 * that takes the whole tap which closes it. */
function Pick({ name, label, triggerRef, children }: { name: string; label: string; triggerRef?: RefObject<HTMLButtonElement | null>; children: ReactNode }) {
  const compact = useCompact();
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      {compact && open && createPortal(<div data-menu-dim="" className="pointer-events-auto fixed inset-0 z-50 bg-black/10" onClick={(e) => { e.stopPropagation(); setOpen(false); }} />, document.body)}
      <DropdownMenuTrigger asChild onPointerDown={(e) => { if (compact) e.preventDefault(); }} onClick={() => { if (compact) setOpen(true); }}>
        <Button ref={triggerRef} variant="outline" title={name} className={cn('h-auto max-w-full shrink whitespace-normal py-1 text-left', compact ? 'min-h-11' : 'min-h-9')}>{label}<ChevronDownIcon aria-hidden /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" data-bottom-sheet="" aria-label={name} aria-labelledby={undefined} className="max-h-(--radix-dropdown-menu-content-available-height) min-w-[min(14rem,100vw)] overflow-y-auto"
        onPointerDownOutside={(e) => { if (compact) e.preventDefault(); }}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Radios<K extends string>({ value, options, onPick }: { value: string; options: readonly { key: K; label: string }[]; onPick: (k: K) => void }) {
  return (
    <DropdownMenuRadioGroup value={value} onValueChange={(v) => { const o = options.find((x) => x.key === v); if (o) onPick(o.key); }}>
      {options.map((o) => (
        <DropdownMenuRadioItem key={o.key} value={o.key} className={ROW}>
          {o.label}<Menu.ItemIndicator className="ml-auto pl-3 text-xs text-muted-foreground">Shown</Menu.ItemIndicator>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

/** A tick in a menu that stays open, so several can be set. */
function Tick({ checked, onChange, count, children }: { checked: boolean; onChange: () => void; count?: number; children: ReactNode }) {
  return (
    <Menu.CheckboxItem checked={checked} onCheckedChange={onChange} onSelect={(e) => e.preventDefault()}
      className={cn('flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground', ROW)}>
      <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-sm border">{checked && <CheckIcon className="size-3" />}</span>
      <span className="min-w-0 flex-1">{children}</span>
      {count !== undefined && <span className="pl-3 text-xs text-muted-foreground tabular-nums">{count}</span>}
    </Menu.CheckboxItem>
  );
}

/** The four pickers: how long, what, by whom, grouped how. */
export function Filters({ f, set, today, counts, rangeButton, onDates }: { f: ActivityFilters; set: (f: ActivityFilters) => void; today: string; counts: Record<ActivityKind, number>; rangeButton: RefObject<HTMLButtonElement | null>; onDates: () => void }) {
  const compact = useCompact();
  const keep = (e: Event, kinds: ActivityKind[]) => { e.preventDefault(); set({ ...f, kinds }); };
  return (
    <>
      <Pick name="Time range" label={rangeLabel(f, today)} triggerRef={rangeButton}>
        <Radios value={f.preset} options={PRESETS} onPick={(preset) => set({ ...f, preset, from: null, to: null })} />
        <DropdownMenuSeparator />
        <DropdownMenuItem data-free="" className={ROW} onSelect={onDates}>Pick dates...</DropdownMenuItem>
      </Pick>
      <Pick name="Kinds of event" label={kindLabel(f)}>
        <DropdownMenuItem data-free="" className={ROW} onSelect={(e) => keep(e, [...ACTIVITY_KINDS])}>All kinds</DropdownMenuItem>
        <DropdownMenuItem data-free="" className={ROW} onSelect={(e) => keep(e, [])}>No kinds</DropdownMenuItem>
        <DropdownMenuSeparator />
        {KINDS.map(({ kind, label }) => (
          <Tick key={kind} count={counts[kind]} checked={f.kinds.includes(kind)} onChange={() => set({ ...f, kinds: ACTIVITY_KINDS.filter((k) => (k === kind ? !f.kinds.includes(k) : f.kinds.includes(k))) })}>{label}</Tick>
        ))}
        <DropdownMenuSeparator />
        <Tick checked={f.failedOnly} onChange={() => set({ ...f, failedOnly: !f.failedOnly })}>Only failures</Tick>
        {compact && <DropdownMenuItem className={cn(ROW, 'justify-center font-medium')}>Done</DropdownMenuItem>}
      </Pick>
      <Pick name="Done by" label={WHO.find((w) => w.key === f.who)!.label}>
        <Radios value={f.who} options={WHO} onPick={(who) => set({ ...f, who })} />
      </Pick>
      <Pick name="Grouping" label={GROUPS.find((g) => g.key === f.group)!.label}>
        <Radios value={f.group} options={GROUPS} onPick={(group) => set({ ...f, group })} />
      </Pick>
    </>
  );
}

/** Drawn by the page outside its two layouts, so turning the screen keeps the box and what was typed in it. */
export function DatesDialog({ open, onClose, f, set, today, back }: { open: boolean; onClose: () => void; f: ActivityFilters; set: (f: ActivityFilters) => void; today: string; /** Where focus goes on closing. */ back: () => HTMLElement | null }) {
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent showCloseButton={false} aria-describedby={undefined} onCloseAutoFocus={(e) => { e.preventDefault(); back()?.focus(); }}>
        <DialogTitle>Pick dates</DialogTitle>
        <DatesForm f={f} today={today} onCancel={onClose} onShow={(from, to) => { set({ ...f, preset: 'custom', from, to }); onClose(); }} />
      </DialogContent>
    </Dialog>
  );
}

/** Mounted afresh each time the dialog opens, on the days now shown: Cancel changes nothing. */
function DatesForm({ f, today, onShow, onCancel }: { f: ActivityFilters; today: string; onShow: (from: string | null, to: string | null) => void; onCancel: () => void }) {
  const compact = useCompact();
  const [now] = useState(() => range(f, today));
  const [from, setFrom] = useState(now.from ?? '');
  const [to, setTo] = useState(now.to);
  const [error, setError] = useState<{ field: number; text: string } | null>(null);
  const errorId = useId();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fields = [...e.currentTarget.querySelectorAll('input')];
    // A half-typed date reads as empty: it is not "no start".
    const half = fields.findIndex((el) => el.validity.badInput);
    const outside = [from, to].findIndex((v) => v && !isDayInput(v));
    const bad = half >= 0 ? { field: half, text: 'Finish the date, or clear it.' }
      : outside >= 0 ? { field: outside, text: `Pick a date from ${MIN_DAY.slice(0, 4)} on.` }
        : to > today ? { field: 1, text: 'The end date is after today.' }
          : from > (to || today) ? (to ? { field: 1, text: 'The end date is before the start.' } : { field: 0, text: 'The start date is after today.' }) : null;
    if (bad) { setError(bad); fields[bad.field].focus(); return; }
    onShow(from || null, to && to !== today ? to : null); // an end of today, or none, follows today
  };
  const h = compact ? 'h-11' : 'h-9';
  const field = (n: number, label: string, value: string, change: (v: string) => void) => (
    <label className="grid content-start gap-1 text-sm font-semibold">{label}
      <Input type="date" max={today} value={value} className={cn('font-normal', h, compact && 'text-base')} onChange={(e) => { change(e.target.value); setError(null); }}
        aria-invalid={error?.field === n || undefined} aria-describedby={error?.field === n ? errorId : undefined} />
    </label>
  );
  return (
    <form noValidate onSubmit={submit} className="grid gap-3">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(10rem,100%),1fr))] gap-3">
        {field(0, 'From', from, setFrom)}
        {field(1, 'To', to, setTo)}
      </div>
      {error && <p id={errorId} role="alert" className="text-sm text-destructive">{error.text}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" className={h} onClick={onCancel}>Cancel</Button>
        <Button type="submit" className={h}>Show</Button>
      </div>
    </form>
  );
}
