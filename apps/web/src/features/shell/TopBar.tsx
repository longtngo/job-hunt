import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NewChip } from '@/features/shared/MetaLine';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';

export interface TopBarProps { inboxCount: number; inboxNew: number; filter: string; onFilter: (q: string) => void; onProfile: () => void; profileOpen?: boolean; onAdd?: () => void; searching?: boolean; filterShown?: boolean }

export const TopBar = ({ inboxCount, inboxNew, filter, onFilter, onProfile, profileOpen = false, onAdd, searching = false, filterShown = true }: TopBarProps) => (
  <header className="flex flex-wrap items-center gap-3 border-b bg-card px-4 py-2.5">
    <h1 className="text-base font-bold">Job hunt</h1>
    <TabsList>
      <TabsTrigger value="inbox">Inbox ({inboxCount}){inboxNew > 0 && <> <NewChip className="ml-1">{inboxNew} new</NewChip></>}</TabsTrigger>
      <TabsTrigger value="board">Board</TabsTrigger>
      <TabsTrigger value="searches">Searches{searching && <span role="img" aria-label="(a search is running)" className="size-2 rounded-full bg-primary" />}</TabsTrigger>
    </TabsList>
    {filterShown && <Input type="search" className="order-last w-full md:order-none md:w-auto md:min-w-56 md:max-w-xs md:flex-1" placeholder="Filter by company, title, tech, place" aria-label="Filter" value={filter} onChange={(e) => onFilter(e.target.value)} />}
    <div className="ml-auto flex gap-2">
      <Button variant={profileOpen ? 'secondary' : 'ghost'} aria-current={profileOpen ? 'page' : undefined} onClick={onProfile}>Profile &amp; settings</Button>
      <Button onClick={onAdd}>Add jobs</Button>
    </div>
  </header>
);
