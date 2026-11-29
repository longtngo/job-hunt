import { ACTIVITY_KINDS, MIN_DAY, type ActivityKind, type ActivityWho } from '@jh/shared';
import { useId, useState } from 'react';
import { RadioGroup as RadioItems } from 'radix-ui';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { RadioGroup } from '@/components/ui/radio-group';
import { cn } from '@/lib/utils';
import { KINDS, differs, isDayInput, range, type ActivityFilters, type Preset } from './logic';

export const PRESETS: { key: Exclude<Preset, 'custom'>; label: string }[] = [
  { key: 'today', label: 'Today' }, { key: '7', label: 'Last 7 days' }, { key: '30', label: 'Last 30 days' }, { key: 'month', label: 'This month' }, { key: 'all', label: 'All time' },
];
export const KIND_DOT: Record<ActivityKind, string> = {
  added: 'bg-emerald-500', status: 'bg-sky-500', dismiss: 'bg-zinc-400', rating: 'bg-amber-500', round: 'bg-violet-500', ai: 'bg-pink-500', learning: 'bg-teal-500', search: 'bg-orange-500',
};
const GROUPS = [{ key: 'day', label: 'Day' }, { key: 'job', label: 'Job' }] as const;
export const WHO_LABEL: Record<ActivityWho, string> = { you: 'You', app: 'App', ai: 'AI' };
const WHO: { key: 'all' | ActivityWho; label: string }[] = [{ key: 'all', label: 'Anyone' }, ...(['you', 'app', 'ai'] as const).map((key) => ({ key, label: WHO_LABEL[key] }))];

const Group = ({ title, children }: { title: string; children: React.ReactNode | ((id: string) => React.ReactNode) }) => {
  const id = useId();
  return <div role="group" aria-labelledby={id} className="grid gap-1.5"><h3 id={id} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>{typeof children === 'function' ? children(id) : children}</div>;
};
/** One pick out of a few, as a row of chips on a real radio group: one Tab stop, the arrow keys move and select. Only the chip row is the radiogroup. */
function Chips<K extends string>({ labelledBy, value, options, onPick, className }: { labelledBy: string; value: string; options: readonly { key: K; label: string }[]; onPick: (k: K) => void; className?: string }) {
  return (
    <RadioGroup aria-labelledby={labelledBy} value={value} onValueChange={(v) => { const o = options.find((x) => x.key === v); if (o) onPick(o.key); }} className={cn('flex gap-1.5', className)}>
      {options.map((o) => <RadioItems.Item key={o.key} value={o.key} className={buttonVariants({ size: 'sm', variant: value === o.key ? 'default' : 'outline' })}>{o.label}</RadioItems.Item>)}
    </RadioGroup>
  );
}

/** A day field keeps what is typed apart from the filters: a valid day not after today is applied as it lands, an empty field clears only when
 * the field is left or on Enter (a year typed digit by digit passes through 0002 and an empty value), and a half-typed day (the browser
 * reports an empty value with `badInput`) or a day outside lo..hi (after today, or past the other end of the range) goes back to the applied one. */
function DayField({ label, applied, cleared, lo, hi, onApply }: { label: string; applied: string | null; cleared: string; lo: string; hi: string; onApply: (v: string | null) => void }) {
  const [draft, setDraft] = useState(applied ?? '');
  const [shown, setShown] = useState(applied);
  if (applied !== shown) { setShown(applied); setDraft(applied ?? ''); }
  const usable = (v: string) => isDayInput(v) && v >= lo && v <= hi;
  const leave = (el: HTMLInputElement) => {
    if (el.validity.badInput) { setDraft(applied ?? ''); el.value = applied ?? ''; return; } // a blank segment reads as ''; it is not a clear
    if (draft === (applied ?? '')) return;
    if (draft === '') { onApply(null); setDraft(cleared); } // what an emptied field shows once cleared: no start, or today
    else if (usable(draft)) onApply(draft);
    else setDraft(applied ?? '');
  };
  return (
    <label className="grid gap-0.5">{label}
      <Input type="date" min={lo} max={hi} value={draft}
        onChange={(e) => { setDraft(e.target.value); if (usable(e.target.value) && e.target.value !== applied) onApply(e.target.value); }}
        onBlur={(e) => leave(e.currentTarget)} onKeyDown={(e) => { if (e.key === 'Enter') leave(e.currentTarget); }} />
    </label>
  );
}

export function ActivityRail({ f, set, onReset, today, counts, shown, className }: { f: ActivityFilters; set: (f: ActivityFilters) => void; onReset: () => void; today: string; counts: Record<ActivityKind, number>; shown: number; className?: string }) {
  const r = range(f, today);
  return (
    <aside id="activity-rail" aria-label="Filters" className={cn('min-w-0 gap-4 md:sticky md:top-4 md:grid md:self-start', className)}>
      <Group title="Group by">
        {(id) => <Chips labelledBy={id} value={f.group} options={GROUPS} onPick={(group) => set({ ...f, group })} />}
      </Group>
      <Group title="Date range">
        {(id) => (
          <>
            <Chips labelledBy={id} value={f.preset} options={PRESETS} onPick={(preset) => set({ ...f, preset, from: null, to: null })} className="flex-wrap" />
            <div className="grid grid-cols-2 gap-2 text-xs">
              <DayField label="From" applied={r.from} cleared="" lo={MIN_DAY} hi={r.to} onApply={(v) => set({ ...f, preset: 'custom', from: v, to: f.to })} />
              <DayField label="To" applied={r.to} cleared={today} lo={r.from ?? MIN_DAY} hi={today} onApply={(v) => set({ ...f, preset: 'custom', from: r.from, to: v })} />
            </div>
          </>
        )}
      </Group>
      <Group title="What">
        <div className="flex gap-3 text-xs">
          <button type="button" aria-label="All kinds" className="text-primary underline-offset-4 hover:underline" onClick={() => set({ ...f, kinds: [...ACTIVITY_KINDS] })}>All</button>
          <button type="button" aria-label="None of the kinds" className="text-primary underline-offset-4 hover:underline" onClick={() => set({ ...f, kinds: [] })}>None</button>
        </div>
        {KINDS.map(({ kind, label }) => (
          <label key={kind} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={f.kinds.includes(kind)} onChange={() => set({ ...f, kinds: ACTIVITY_KINDS.filter((k) => (k === kind ? !f.kinds.includes(k) : f.kinds.includes(k))) })} />
            <span aria-hidden className={cn('size-2 shrink-0 rounded-full', KIND_DOT[kind])} />
            <span className="min-w-0 flex-1">{label}</span>
            <span className="text-xs text-muted-foreground">{counts[kind]}</span>
          </label>
        ))}
      </Group>
      <Group title="Done by">
        {(id) => <Chips labelledBy={id} value={f.who} options={WHO} onPick={(who) => set({ ...f, who })} className="flex-wrap" />}
      </Group>
      <Group title="Job"><Input aria-label="Filter by job" placeholder="Company, title or words" value={f.q} onChange={(e) => set({ ...f, q: e.target.value })} /></Group>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.failedOnly} onChange={() => set({ ...f, failedOnly: !f.failedOnly })} />Only failures</label>
      <div className="flex items-center gap-2 border-t pt-2 text-sm">
        <span className="flex-1 text-muted-foreground">{shown} shown</span>
        {differs(f) && <Button size="sm" variant="ghost" onClick={onReset}>Reset filters</Button>}
      </div>
    </aside>
  );
}
