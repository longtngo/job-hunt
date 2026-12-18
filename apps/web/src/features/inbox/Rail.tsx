import { cn } from '@/lib/utils';

export interface RailItem { id: string; label: string; count: number; disabled: boolean }

/** The Inbox's sections with their counts: a left rail from `lg` up, a wrapping row of chips below it. A click scrolls the section's
 * heading to the top and focuses it. The first enabled item has the raised look; it is a static look, not "you are here". */
export function Rail({ items, onGo }: { items: RailItem[]; onGo?: (id: string) => void }) {
  const raised = items.find((i) => !i.disabled);
  const go = (i: RailItem) => {
    // aria-disabled, not disabled (focus is kept), so Enter still clicks: the guard is here.
    if (i.disabled) return;
    onGo?.(i.id); // opens a folded section first, in a flushSync, so its heading is open before the scroll and focus
    const h = document.getElementById(i.id);
    h?.scrollIntoView({ block: 'start' });
    h?.focus({ preventScroll: true });
  };
  return (
    <nav aria-label="Inbox sections" className="mb-4 flex flex-wrap gap-1.5 lg:sticky lg:top-2 lg:mb-0 lg:flex-col lg:flex-nowrap lg:gap-0.5 lg:rounded-[10px] lg:bg-muted lg:p-[3px]">
      {items.map((i) => (
        <button
          key={i.id}
          type="button"
          aria-disabled={i.disabled || undefined}
          onClick={() => go(i)}
          className={cn(
            'group flex items-center justify-between gap-2 rounded-full border bg-card px-2.5 py-1 text-left text-[13.5px] text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 aria-disabled:cursor-default aria-disabled:opacity-50 max-sm:min-h-10',
            'lg:rounded-[7px] lg:border-0 lg:bg-transparent lg:px-2.5 lg:py-1.5',
            i === raised && 'font-medium text-foreground lg:bg-card lg:shadow-sm',
          )}
        >
          <span>{i.label}</span>
          <span className={cn('rounded-full bg-muted px-[7px] text-xs tabular-nums lg:bg-card', i === raised && 'lg:bg-muted')}>{i.count}</span>
        </button>
      ))}
    </nav>
  );
}
