import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useCompact } from '@/lib/use-compact';

export type Item =
  | { sep: true }
  | { label: ReactNode; /** Shown small at the end; part of the item's name. */ hint?: string; onSelect?: () => void; href?: string; disabled?: boolean; sub?: Item[] };

const ROW = 'min-h-9 max-[839px]:min-h-11 [@media(height<480px)]:min-h-11';
// The item focus goes to when the menu's content is swapped for a submenu (or back): the one that had it is gone.
const take = (e: HTMLElement | null) => e?.focus();

/** A menu behind one button. An item with `sub` swaps the menu's content in place (a flyout has no room on a phone). */
export function ActionMenu({ trigger, label, items, align = 'end' }: { trigger: ReactElement; label: string; items: Item[]; align?: 'start' | 'end' }) {
  const [sub, setSub] = useState<number | null>(null);
  const [swapped, setSwapped] = useState(false);
  // A bottom sheet opens at the press and can lie under the finger: letting go must not pick what appeared there, only a press that
  // started on the menu does.
  const compact = useCompact();
  const pressed = useRef(false);
  const at = sub === null ? undefined : items[sub];
  const list = at && 'sub' in at && at.sub ? at.sub : items;
  const swap = (e: Event, to: number | null) => { e.preventDefault(); setSub(to); setSwapped(true); };
  return (
    <DropdownMenu onOpenChange={(o) => { if (!o) { setSub(null); setSwapped(false); pressed.current = false; } }}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align={align} data-bottom-sheet="" onPointerDownCapture={() => { pressed.current = true; }} onPointerUpCapture={(e) => { if (compact && !pressed.current) e.stopPropagation(); }} className="max-h-(--radix-dropdown-menu-content-available-height) min-w-56 overflow-y-auto" aria-label={label} aria-labelledby={undefined}>
        {list !== items && at && 'label' in at && (
          <DropdownMenuItem key="back" ref={take} className={ROW} onSelect={(e) => swap(e, null)}><ChevronLeft />Back</DropdownMenuItem>
        )}
        {list.map((it, i) => {
          if ('sep' in it) return <DropdownMenuSeparator key={i} />;
          const key = `${sub ?? 'top'}-${i}`;
          const body = <>{it.label}{it.hint && <span className="ml-auto pl-3 text-xs text-muted-foreground">{it.hint}</span>}</>;
          const first = swapped && list === items && i === 0 ? take : undefined;
          if (it.href) return <DropdownMenuItem key={key} ref={first} className={ROW} asChild><a href={it.href} target="_blank" rel="noopener noreferrer">{body}</a></DropdownMenuItem>;
          return (
            <DropdownMenuItem key={key} ref={first} className={ROW} disabled={it.disabled} onSelect={it.sub ? (e) => swap(e, i) : it.onSelect}>
              {body}{it.sub && <ChevronRight className="ml-auto" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
