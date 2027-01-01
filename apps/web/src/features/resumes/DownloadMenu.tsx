import { useState, type ComponentProps } from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import type { As } from '@/api/hooks';

const AS: [As, string][] = [['pdf', 'PDF'], ['word', 'Word (.docx)']];

/** Download as PDF or Word (backlog 251). `icon`: no word on the button. `may`: asked at the press; false says why by itself, and nothing opens. */
export function DownloadMenu({ onPick, icon = false, may = () => true, ...button }: { onPick: (as: As) => void; icon?: boolean; may?: () => boolean } & Omit<ComponentProps<typeof Button>, 'onClick' | 'children' | 'size'>) {
  const [open, setOpen] = useState(false);
  const change = (to: boolean) => { if (!to || may()) setOpen(to); };
  return (
    <DropdownMenu open={open} onOpenChange={change}>
      {/* On the click, not the press under it: what `may` says can move the focus. Keys open it through Radix, which cancels their click. */}
      <DropdownMenuTrigger asChild onPointerDown={(e) => e.preventDefault()} onClick={() => change(!open)}>
        <Button variant="outline" size={icon ? 'icon' : 'default'} aria-label="Download" title="Download" {...button}><Download aria-hidden />{!icon && 'Download'}</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {AS.map(([as, label]) => <DropdownMenuItem key={as} className="min-h-9 compact:min-h-11" onSelect={() => onPick(as)}>{label}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
