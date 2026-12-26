import { Keyboard, Monitor, Moon, Plug, Settings, Sun, UserRound } from 'lucide-react';
import { cn } from 'cn';
import { useTheme } from 'next-themes';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useCompact } from '@/lib/use-compact';
import { initialOf } from './initial';
import { Kbd, showShortcuts } from './Shortcuts';

const THEMES = [['light', 'Light', Sun], ['dark', 'Dark', Moon], ['system', 'System', Monitor]] as const;

// Radix gives a menu no Left/Right; the switch is one row, so they step between its three choices, wrapping at the ends.
const step = (e: React.KeyboardEvent<HTMLDivElement>) => {
  const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!by) return;
  const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  const at = radios.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  radios[(at + by + radios.length) % radios.length].focus();
};

export function ProfileMenu({ name, current, onProfile, onIntegrations }: { name: string | null; current: boolean; onProfile: () => void; onIntegrations?: () => void }) {
  const { theme, setTheme } = useTheme();
  const compact = useCompact();
  const tall = compact ? 'min-h-11' : 'min-h-9';
  const letter = initialOf(name);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          // A named trigger takes the default (pine) variant: ghost's open-state background would turn the initial grey while the menu shows.
          variant={letter ? 'default' : 'ghost'} size="icon" aria-label={letter ? `Profile menu, ${name}` : 'Profile menu'} title={letter ? `Profile menu, ${name}` : 'Profile menu'} aria-current={current ? 'page' : undefined}
          className={cn('flex-none rounded-full border font-semibold', compact ? 'size-[44px]' : 'size-9', !letter && 'bg-secondary', current ? 'ring-2' : 'data-[state=open]:ring-2', 'ring-ring ring-offset-2 ring-offset-card')}
        >
          {letter ?? <UserRound />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        {letter && (
          <>
            <DropdownMenuLabel>
              <div className="truncate text-sm font-semibold text-foreground" title={name ?? undefined}>{name}</div>
              <div>From your LinkedIn login</div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem data-free="" onSelect={onProfile} className={tall}><Settings />Profile &amp; settings</DropdownMenuItem>
        {onIntegrations && <DropdownMenuItem data-free="" onSelect={onIntegrations} className={tall}><Plug />Integrations</DropdownMenuItem>}
        {/* After the menu has gone: it gives focus back to its button, which the box then returns it to. */}
        {!compact && <DropdownMenuItem data-free="" onSelect={() => setTimeout(showShortcuts)} className={tall}><Keyboard />Keyboard shortcuts<span className="ml-auto"><Kbd k="?" /></span></DropdownMenuItem>}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={setTheme} aria-label="Theme" onKeyDown={step} className="flex gap-0.5 rounded-lg bg-muted p-0.5">
          {THEMES.map(([value, label, Icon]) => (
            <DropdownMenuRadioItem key={value} value={value} onSelect={(e) => e.preventDefault()} className={cn(tall, 'flex-1 justify-center data-[state=checked]:bg-card data-[state=checked]:font-semibold data-[state=checked]:shadow-sm')}>
              <Icon />{label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
