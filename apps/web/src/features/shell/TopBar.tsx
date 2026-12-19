import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/features/shared/MetaLine';
import { ProfileMenu } from '@/features/shell/ProfileMenu';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';

export interface TopBarProps { inboxCount: number; inboxNew: number; /** Runs in the slot and the queue; null while the read is unknown (no count). */ applying: number | null; needsYou: number; filter: string; onFilter: (q: string) => void; onProfile: () => void; onIntegrations?: () => void; name?: string | null; profileOpen?: boolean; onAdd?: () => void; searching?: boolean; filterShown?: boolean; /** The Applying tab: off with Apply for me, unless a run waits at "Did it go through?". */ applyingShown?: boolean }

/** A tab's count as a badge: green with "<k> new" for new jobs, amber with "<k> needs you" for a run waiting on you, else grey. */
const count = (n: number, extra: number, label: string, hot: string) => (
  <Badge className={`px-1.5 text-[10.5px] font-bold ${extra > 0 ? hot : 'bg-foreground/10 text-foreground'}`} title={extra > 0 ? `${extra} ${label}` : undefined}>
    {n}{extra > 0 && <span className="sr-only">, {extra} {label}</span>}
  </Badge>
);

export const TopBar = ({ inboxCount, inboxNew, applying, needsYou, filter, onFilter, onProfile, onIntegrations, name, profileOpen = false, onAdd, searching = false, filterShown = true, applyingShown = true }: TopBarProps) => (
  <header className="flex flex-wrap items-center gap-3 border-b bg-card px-4 py-2.5">
    <div className="flex items-center gap-2">
      <img src="/icon.svg" alt="" width={26} height={26} />
      <h1 className="text-base font-bold">Job hunt</h1>
    </div>
    {/* As v3 at phone width: 13px labels, 4px tab padding and 6px badges, so Inbox, Applying and Board fit in 360px with both badges;
        counts too long for that wrap Board to a second row rather than scroll the page. */}
    <TabsList className="max-w-full max-sm:h-auto! max-sm:flex-wrap max-sm:[&>button]:h-7 max-sm:[&>button]:gap-1 max-sm:[&>button]:px-1 max-sm:[&>button]:text-[13px]">
      <TabsTrigger value="inbox">Inbox {count(inboxCount, inboxNew, 'new', 'bg-primary text-primary-foreground')}</TabsTrigger>
      {applyingShown && <TabsTrigger value="applying">Applying {applying !== null && count(applying, needsYou, 'needs you', 'bg-mid-soft text-mid')}</TabsTrigger>}
      <TabsTrigger value="board">Board</TabsTrigger>
      <TabsTrigger value="searches">Searches{searching && <span role="img" aria-label="(a search is running)" className="size-2 rounded-full bg-primary" />}</TabsTrigger>
      <TabsTrigger value="activity">Activity</TabsTrigger>
    </TabsList>
    {filterShown && <Input type="search" className="order-last w-full md:order-none md:w-auto md:min-w-56 md:max-w-xs md:flex-1" placeholder="Filter by company, title, tech, place" aria-label="Filter" value={filter} onChange={(e) => onFilter(e.target.value)} />}
    <div className="ml-auto flex items-center gap-2">
      <Button onClick={onAdd}>Add jobs</Button>
      <ProfileMenu name={name ?? null} current={profileOpen} onProfile={onProfile} onIntegrations={onIntegrations} />
    </div>
  </header>
);
