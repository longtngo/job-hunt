import { Clock, X } from 'lucide-react';
import { useMarkWakeSeen, useStaleOk } from '@/api/hooks';
import { copy, isSystemStatus, statusLabel } from '@jh/shared';
import { cn } from '@/lib/utils';

export { statusLabel };
/** The column a card says it is in: a job being read sits in the Inbox. */
export const columnLabel = (status: string) => (isSystemStatus(status) ? 'Inbox' : statusLabel(status));
export const Badge = ({ className, ...p }: React.ComponentProps<'span'>) => (
  <span className={cn('inline-block rounded-full border border-transparent bg-muted px-[7px] py-px text-[11.5px] text-muted-foreground', className)} {...p} />
);
// The badge x's are 12 px of their own; on a phone their tap area is a 44 px ::after centred on them, absolutely positioned so it
// is out of flow and cannot grow the badge. content-[''] is needed: Tailwind does not emit a content for after: utilities on its own.
const xHitArea = "relative compact:after:content-[''] compact:after:absolute compact:after:left-1/2 compact:after:top-1/2 compact:after:size-11 compact:after:-translate-x-1/2 compact:after:-translate-y-1/2";

/** The mark on a job the waker brought back from Snoozed (its `wokeAt` is set). */
export function WokeBadge({ id }: { id: number }) {
  const seen = useMarkWakeSeen();
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <Badge className="inline-flex flex-none items-center gap-1"><Clock className="size-3" aria-hidden />Woke
      <button type="button" aria-label={copy.wokeDismiss.aria} className={cn('-mr-1 rounded-full outline-none compact:min-h-0! hover:bg-foreground/10 focus-visible:ring-3 focus-visible:ring-ring/50', xHitArea)} onClick={(e) => { stop(e); seen.mutate({ ids: [id] }); }}><X className="size-3" aria-hidden /></button>
    </Badge>
  );
}
/** The mark for jobs whose detail has not been opened yet: "New" on a card. */
export const NewChip = () => <Badge className="flex-none bg-new text-[10.5px] font-bold text-primary-foreground">New</Badge>;
/** A count in the bars: above `max` it reads "<max>+", spoken in full. */
export const Capped = ({ n, max = 999, tail = '' }: { n: number; max?: number; tail?: string }) =>
  n > max ? <><span aria-hidden>{max}+{tail}</span><span className="sr-only">{n}{tail}</span></> : <>{n}{tail}</>;
// Past the right end of the label it sits in (which must be `relative`), raised: it covers none of that label's letters, and the
// label keeps a right margin for it (a section label one on each side). The ring is the bar's colour. A caller's className moves it.
const BUBBLE = 'absolute -top-2 left-[calc(100%+2px)] inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[11px] font-bold tabular-nums ring-2 ring-card';
const TONES = { action: 'bg-primary text-primary-foreground', due: 'bg-mid text-card', quiet: 'border border-border bg-muted text-muted-foreground' };
/** A count over a label: 0 draws nothing, null (not read yet) a grey placeholder. */
export const CountBubble = ({ n, tone, className, max }: { n: number | null; tone: keyof typeof TONES; className?: string; max?: number }) =>
  n === 0 ? null : n === null
    ? <span data-slot="count-bubble" aria-hidden className={cn(BUBBLE, 'border border-border bg-muted', className)} />
    : <span data-slot="count-bubble" className={cn(BUBBLE, TONES[tone], className)}><Capped n={n} max={max} /></span>;
/** The dot at a label's top-left for jobs not opened yet, spoken "N new". */
export const NewDot = ({ n, className }: { n: number; className?: string }) =>
  n > 0 ? <span title={`${n} new`} className={cn('absolute -top-1 -left-2.5 size-2 rounded-full bg-new ring-2 ring-card', className)}><span className="sr-only">{n} new</span></span> : null;
/** The stale mark with its x. The x stops its click, so on a card it does not open the job. Pointer and keyboard presses need no stop:
 * the Board's drag sensors ignore presses landing on a button, and the card's Enter check ignores presses from its children. */
export function StaleBadge({ id }: { id: number }) {
  const dismiss = useStaleOk();
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <Badge className="inline-flex items-center gap-1 bg-mid-soft text-mid" title="Scored against an older profile">Old score
      <button type="button" aria-label={copy.staleOk.aria} className={cn('-mr-1 rounded-full outline-none hover:bg-mid/20 focus-visible:ring-3 focus-visible:ring-ring/50 compact:min-h-0!', xHitArea)} onClick={(e) => { stop(e); dismiss.mutate({ ids: [id] }); }}><X className="size-3" aria-hidden /></button>
    </Badge>
  );
}
