import { Fragment, useRef } from 'react';
import { flushSync } from 'react-dom';
import { Plus, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge, Capped, CountBubble, NewDot } from '@/features/shared/MetaLine';
import { ProfileMenu } from '@/features/shell/ProfileMenu';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';

export interface TopBarProps {
  /** Jobs To decide; null while the jobs are still out. */
  inboxCount: number | null; inboxNew: number;
  /** Runs in the slot and the queue; null while the read is unknown (no count). */
  applying: number | null; needsYou: number;
  filter: string; onFilter: (q: string) => void;
  /** Phone layout: the search box was opened by its icon (it also shows while there is search text). */
  finding?: boolean; onFinding?: (open: boolean) => void;
  /** Phone layout: the page's name. */
  title?: string;
  /** A tab was pressed, the current one included. */
  onNav?: () => void;
  onProfile: () => void; onIntegrations?: () => void; name?: string | null; profileOpen?: boolean; onAdd?: () => void; searching?: boolean;
  /** The Applying tab: off with Apply for me, unless a run waits at "Did it go through?". */
  applyingShown?: boolean;
  /** The Resumes tab: only while Optimized resumes is on. */
  resumesShown?: boolean;
  /** Resumes to review or out of date. */
  toReview?: number;
}

// A page tab as a plain word with a line under the current one. The `!` beats the dark theme's transparent border on the line variant.
const TAB = 'h-full flex-none rounded-none border-0 border-b-2 border-transparent px-1 min-[900px]:px-2 after:hidden data-active:border-b-primary! data-active:font-semibold min-[1100px]:px-3';

export const TopBar = ({ inboxCount, inboxNew, applying, needsYou, filter, onFilter, finding = false, onFinding, title = 'Inbox', onNav, onProfile, onIntegrations, name, profileOpen = false, onAdd, searching = false, applyingShown = true, resumesShown = false, toReview = 0 }: TopBarProps) => {
  const compact = useCompact();
  const input = useRef<HTMLInputElement>(null);
  const icon = useRef<HTMLButtonElement>(null);
  const boxOpen = compact && (finding || !!filter);
  // Clearing keeps focus: on a phone the box closes and its icon takes it, else the box does.
  const clear = () => {
    flushSync(() => { onFilter(''); onFinding?.(false); });
    (icon.current ?? input.current)?.focus();
  };
  const box = (
    <div className={cn('flex min-w-0 items-center gap-2 rounded-md border border-input bg-background pl-3 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50', compact ? 'h-11 flex-1' : 'ml-auto h-9 max-w-65 min-w-56 flex-[1_1_0] max-[900px]:min-w-54')}>
      <Search className="size-4 flex-none text-muted-foreground" aria-hidden />
      <input ref={input} type="search" data-search aria-label="Find a job" placeholder="Find a job" value={filter} autoFocus={compact}
        className={cn('w-full min-w-0 bg-transparent outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none', compact ? 'text-base' : 'text-sm')}
        onChange={(e) => onFilter(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); clear(); } }} />
      {(compact || filter) && <Button variant="ghost" size="icon" aria-label="Clear search" title="Clear search" className={compact ? 'size-11' : 'size-8'} onClick={clear}><X /></Button>}
    </div>
  );
  const profile = <ProfileMenu key="profile" name={name ?? null} current={profileOpen} onProfile={onProfile} onIntegrations={onIntegrations} />;
  const logo = <img key="logo" src="/icon.svg" alt="" width={28} height={28} />;
  // One <header> and keyed children for both layouts: the profile menu stays mounted, open and focused, across the limit.
  return (
    <header className={compact ? 'flex min-h-14 flex-none items-center gap-1 border-b bg-card py-1 pr-1 pl-4 [@media(height<480px)]:min-h-11 [@media(height<480px)]:py-0' : 'flex min-h-14 flex-none flex-wrap items-center gap-x-2 border-b bg-card px-4 max-[900px]:gap-x-1.5 max-[900px]:px-3'}>
      {compact ? (boxOpen ? [<div key="box" className="flex min-w-0 flex-1 pr-3">{box}</div>] : [
        logo,
        <h1 key="title" tabIndex={-1} className="ml-1 min-w-0 flex-1 truncate text-xl font-semibold outline-none">{title}</h1>,
        <Button key="find" ref={icon} variant="ghost" size="icon" data-search aria-label="Find a job" title="Find a job" className="size-[44px]" onClick={() => onFinding?.(true)}><Search /></Button>,
        <Button key="add" variant="ghost" size="icon" aria-label="Add jobs" title="Add jobs" className="size-[44px]" onClick={onAdd}><Plus /></Button>,
        profile,
      ]) : [
        logo,
        <h1 key="title" tabIndex={-1} className="mr-1 text-sm font-semibold whitespace-nowrap outline-none max-[1000px]:sr-only">Job hunt</h1>,
        <TabsList key="tabs" variant="line" aria-label="Main" className="h-14! flex-none gap-0 p-0 min-[1100px]:gap-1">
          {/* The spaces keep the words apart in the tab's spoken name; flex draws none of them. */}
          <TabsTrigger value="inbox" data-nav="inbox" onClick={onNav} className={TAB}>
            {/* The margins are the bubble's room, up to "99+", equal so the label is centred, and the same at every count so no tab moves. */}
            <span className="relative mx-7 min-[900px]:mx-5 min-[1100px]:mx-2">Inbox{!!inboxCount && ' '}<CountBubble n={inboxCount} tone="action" max={99} />{inboxNew > 0 && ' '}<NewDot n={inboxNew} /></span>
          </TabsTrigger>
          {applyingShown && <TabsTrigger value="applying" data-nav="applying" onClick={onNav} className={TAB}>Applying {applying !== null && (
            <Badge className={cn('px-1.5 text-xs font-bold', needsYou > 0 ? 'bg-mid-soft text-mid' : 'bg-foreground/10 text-foreground')} title={needsYou > 0 ? `${needsYou} needs you` : undefined}>
              <Capped n={applying} />{needsYou > 0 && <span className="sr-only">, {needsYou} needs you</span>}
            </Badge>
          )}</TabsTrigger>}
          {resumesShown && <TabsTrigger value="resumes" data-nav="resumes" onClick={onNav} className={TAB}>Resumes{toReview > 0 && <>{' '}<Badge className="bg-mid-soft px-1.5 text-xs font-bold text-mid"><Capped n={toReview} /><span className="sr-only"> to review</span></Badge></>}</TabsTrigger>}
          <TabsTrigger value="board" data-nav="board" onClick={onNav} className={TAB}>Board</TabsTrigger>
          <TabsTrigger value="searches" data-nav="searches" onClick={onNav} className={TAB}>Searches{searching && <span role="img" aria-label="(a search is running)" className="size-2 rounded-full bg-primary" />}</TabsTrigger>
          <TabsTrigger value="activity" data-nav="activity" onClick={onNav} className={TAB}>Activity</TabsTrigger>
        </TabsList>,
        <Fragment key="box">{box}</Fragment>,
        // The Resumes tab takes the room of "Add jobs" a little sooner: with every count shown, one row holds.
        <Button key="add" variant="outline" aria-label="Add jobs" title="Add jobs" className={cn('h-9', resumesShown ? 'max-[1100px]:w-9 max-[1100px]:px-0' : 'max-[1000px]:w-9 max-[1000px]:px-0')} onClick={onAdd}><Plus /><span className={resumesShown ? 'max-[1100px]:hidden' : 'max-[1000px]:hidden'}>Add jobs</span></Button>,
        profile,
      ]}
    </header>
  );
};
