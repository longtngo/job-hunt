import { Activity, FileText, Inbox, Search, SquareKanban } from 'lucide-react';
import type { Tab } from '@/app/place';
import { Badge, CountBubble, NewDot } from '@/features/shared/MetaLine';

/** Each page's name; `profile` is the Settings page, reached from the profile menu. */
export const PAGE_NAMES: Record<Tab, string> = { inbox: 'Inbox', resumes: 'Resumes', board: 'Board', searches: 'Searches', activity: 'Activity', profile: 'Settings' };
const ITEMS = [['inbox', Inbox], ['resumes', FileText], ['board', SquareKanban], ['searches', Search], ['activity', Activity]] as const;

// Over the icon's right shoulder, out of the flow, so every button keeps one height; in the short layout's one row, after the label.
const BADGE = 'absolute top-0.5 left-1/2 [@media(height<480px)]:static [@media(height<480px)]:m-0';
// The new dot mirrors it over the left shoulder; in the one row, before the icon.
const DOT = 'top-0.5 right-1/2 left-auto mr-2 [@media(height<480px)]:static [@media(height<480px)]:order-first [@media(height<480px)]:m-0';

export interface BottomNavProps { tab: Tab; onTab: (t: Tab) => void; /** Only while Optimized resumes is on. */ resumesShown?: boolean; /** Resumes to review or out of date. */ toReview?: number; /** As the desktop's tab has them. */ inboxCount: number | null; inboxNew: number; searching: boolean }

/** The phone layout's page switch, in place of the top bar's tabs. */
export const BottomNav = ({ tab, onTab, resumesShown = false, toReview = 0, inboxCount, inboxNew, searching }: BottomNavProps) => (
  <nav aria-label="Main" className="flex flex-none border-t bg-card">
    {ITEMS.map(([value, Icon]) => (value !== 'resumes' || resumesShown) && (
      <button key={value} type="button" data-nav={value} aria-current={tab === value ? 'page' : undefined} onClick={() => onTab(value)}
        className="relative flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset aria-[current=page]:font-semibold aria-[current=page]:text-primary [@media(height<480px)]:min-h-11 [@media(height<480px)]:flex-row [@media(height<480px)]:gap-2">
        <span className="relative">
          <Icon className="size-5" aria-hidden />
          {value === 'searches' && searching && <span role="img" aria-label="(a search is running)" className="absolute -top-0.5 -right-1 size-2 rounded-full bg-primary" />}
        </span>
        <span className="max-w-full truncate">{PAGE_NAMES[value]}</span>
        {value === 'inbox' && <>{!!inboxCount && ' '}<CountBubble n={inboxCount} tone="action" max={99} className={BADGE} />{inboxNew > 0 && ' '}<NewDot n={inboxNew} className={DOT} /></>}
        {value === 'resumes' && toReview > 0 && <>{' '}<Badge className={`${BADGE} bg-mid-soft px-1 text-xs leading-4 font-bold text-mid`}>{toReview}<span className="sr-only"> to review</span></Badge></>}
      </button>
    ))}
  </nav>
);
