import { useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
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
  // By its label: entries come and go under an open menu (a refetch), and a place in the list would then be another entry's.
  const [sub, setSub] = useState<ReactNode>(null);
  const [swapped, setSwapped] = useState(false);
  // In the phone layout the menu is a bottom sheet, and it opens on the click, when the finger is already up. Opened on the press, as a
  // desktop menu is, the sheet lies under the finger and the touch's own click lands on an entry (it finished a job).
  const compact = useCompact();
  const [open, setOpen] = useState(false);
  const change = (o: boolean) => { setOpen(o); if (!o) { setSub(null); setSwapped(false); } };
  const at = sub === null ? undefined : items.find((it) => 'label' in it && it.label === sub);
  const list = at && 'sub' in at && at.sub ? at.sub : items;
  const swap = (e: Event, to: ReactNode) => { e.preventDefault(); setSub(to); setSwapped(true); };
  return (
    <DropdownMenu open={open} onOpenChange={change}>
      {/* The sheet's dimmed page is a real element that takes the whole tap: the menu stays until the finger's click has landed on it, so
          nothing under it (Refresh, "Back") is pressed. The menu makes the body inert, hence pointer-events. */}
      {compact && open && createPortal(<div data-menu-dim="" className="pointer-events-auto fixed inset-0 z-50 bg-black/10" onClick={(e) => { e.stopPropagation(); change(false); }} />, document.body)}
      {/* Keys open it through Radix, which cancels their click. */}
      <DropdownMenuTrigger asChild onPointerDown={(e) => { if (compact) e.preventDefault(); }} onClick={() => { if (compact) change(true); }}>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        align={align} data-bottom-sheet="" className="max-h-(--radix-dropdown-menu-content-available-height) min-w-56 overflow-y-auto" aria-label={label} aria-labelledby={undefined}
        // Closed by the click on the dimmed page above, not on the press.
        onPointerDownOutside={(e) => { if (compact) e.preventDefault(); }}
      >
        {list !== items && at && 'label' in at && (
          <DropdownMenuItem key="back" ref={take} className={ROW} onSelect={(e) => swap(e, null)}><ChevronLeft />Back</DropdownMenuItem>
        )}
        {list.map((it, i) => {
          if ('sep' in it) return <DropdownMenuSeparator key={i} />;
          const key = `${list === items ? 'top' : String(sub)}-${i}`;
          const body = <>{it.label}{it.hint && <span className="ml-auto pl-3 text-xs text-muted-foreground">{it.hint}</span>}</>;
          const first = swapped && list === items && i === 0 ? take : undefined;
          if (it.href) return <DropdownMenuItem key={key} ref={first} className={ROW} asChild><a href={it.href} target="_blank" rel="noopener noreferrer">{body}</a></DropdownMenuItem>;
          return (
            <DropdownMenuItem key={key} ref={first} className={ROW} disabled={it.disabled} onSelect={it.sub ? (e) => swap(e, it.label) : it.onSelect}>
              {body}{it.sub && <ChevronRight className="ml-auto" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
