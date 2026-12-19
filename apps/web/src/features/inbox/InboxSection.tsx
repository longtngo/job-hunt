import { createContext, use, type ReactNode, type Ref } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Folded sections by heading id, and the setter; the Inbox provides it (with the Rail). None: every section open, no fold memory. */
export const Folds = createContext<{ folded: Record<string, boolean>; setFold: (id: string, folded: boolean) => void } | null>(null);

/** Whether the section or group `id` is folded (never, outside the Inbox's Folds). */
export const useFolded = () => {
  const f = use(Folds);
  return (id: string) => !!f?.folded[id];
};

/** The chevron button that folds the section or group `id` (a no-op outside the Inbox's Folds). */
export function FoldButton({ id, children }: { id: string; children: ReactNode }) {
  const f = use(Folds);
  const folded = useFolded()(id);
  return (
    <button type="button" aria-expanded={!folded} onClick={() => f?.setFold(id, !folded)} className="inline-flex items-baseline gap-1.5">
      <ChevronRight aria-hidden className={cn('size-4 self-center transition-transform', !folded && 'rotate-90')} />
      {children}
    </button>
  );
}

/** One Inbox section: its header is the fold button. Open: subtitle `sub`, `actions`, then `children`. Folded: count and `summary`
 * (the first names) on one line. The heading keeps `id` and tabIndex -1: the Rail, HOMES and Rejected's focus code aim at it.
 * The count sits outside the h2, so the heading's name stays the title. */
export function InboxSection({ id, title, count, summary, sub, actions, children, ref, className, 'data-focus-home': focusHome, 'data-focus-group': focusGroup }: {
  id: string; title: string; count: number; summary: string; sub?: ReactNode; actions?: ReactNode;
  children: ReactNode; ref?: Ref<HTMLElement>; className?: string; 'data-focus-home'?: boolean; 'data-focus-group'?: boolean;
}) {
  const folded = useFolded()(id);
  return (
    <section ref={ref} aria-labelledby={id} className={className} data-focus-group={focusGroup || undefined}>
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={id} tabIndex={-1} data-focus-home={focusHome || undefined} className="outline-none text-lg font-semibold">
          <FoldButton id={id}>{title}</FoldButton>
        </h2>
        <span className="text-sm tabular-nums text-muted-foreground">{count}</span>
        {folded ? <span data-summary className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{summary}</span> : sub}
        {!folded && actions && <div className="ml-auto flex gap-1.5">{actions}</div>}
      </div>
      {!folded && children}
    </section>
  );
}

export const firstNames = (names: string[], n = 3) => names.slice(0, n).join(', ') + (names.length > n ? ` +${names.length - n}` : '');
