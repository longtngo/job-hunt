import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NewChip } from '@/features/shared/MetaLine';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';

export interface TopBarProps { inboxCount: number; inboxNew: number; filter: string; onFilter: (q: string) => void; onProfile: () => void; profileOpen?: boolean; onAdd?: () => void }

export const TopBar = ({ inboxCount, inboxNew, filter, onFilter, onProfile, profileOpen = false, onAdd }: TopBarProps) => (
  <header className="flex flex-wrap items-center gap-3 border-b bg-card px-4 py-2.5">
    <h1 className="text-base font-bold">Job hunt</h1>
    <TabsList>
      <TabsTrigger value="inbox">Inbox ({inboxCount}){inboxNew > 0 && <> <NewChip className="ml-1">{inboxNew} new</NewChip></>}</TabsTrigger>
      <TabsTrigger value="board">Board</TabsTrigger>
    </TabsList>
    <Input type="search" className="order-last w-full md:order-none md:w-auto md:min-w-56 md:max-w-xs md:flex-1" placeholder="Filter by company, title, tech, place" aria-label="Filter" value={filter} onChange={(e) => onFilter(e.target.value)} />
    <div className="ml-auto flex gap-2">
      <Button variant={profileOpen ? 'secondary' : 'ghost'} aria-current={profileOpen ? 'page' : undefined} onClick={onProfile}>Profile &amp; settings</Button>
      <Button onClick={onAdd}>Add jobs</Button>
    </div>
  </header>
);
