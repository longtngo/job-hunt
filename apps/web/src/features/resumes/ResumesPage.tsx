import { useEffect, useRef, useState } from 'react';
import { useCareer, useGeneralResume } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { dayOrToday } from '@/lib/format';
import { HANDLE, useSplit } from '@/lib/resize';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { GeneralResume, message } from './GeneralResume';

const inHistory = () => !!(window.history.state as { jhResume?: boolean } | null)?.jhResume;

/** The Resumes tab: the list, with the general resume beside it; on a phone the list, then the resume's own page. `onPage`: that page has the screen. */
export function ResumesPage({ onCareer, onProfile, onInbox, onPage, home = 0 }: { onCareer: () => void; /** To the contact the resume prints. */ onProfile: () => void; onInbox: () => void; onPage?: (page: boolean) => void; /** Counts the presses of this tab's own button: each goes back to the list. */ home?: number }) {
  const compact = useCompact();
  const career = useCareer();
  const general = useGeneralResume(career.data?.on === true);
  const split = useSplit('resumes');
  // A phone's page stands on a history entry of its own (as a Settings page does), so the browser's Back returns to the list.
  const [open, setOpen] = useState(inHistory);
  useEffect(() => {
    const pop = () => setOpen(inHistory());
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  const page = compact && open;
  useEffect(() => { onPage?.(page); }, [page]);
  useEffect(() => () => onPage?.(false), []);
  const pick = () => {
    if (!compact) return;
    const state = window.history.state as { n?: number } | null;
    window.history.pushState({ ...state, n: (state?.n ?? 0) + 1, jhResume: true }, '');
    setOpen(true);
  };
  const back = () => { if (inHistory()) window.history.back(); else setOpen(false); };
  // Only a press made while this is mounted: one that brought the tab here moves nothing.
  const pressed = useRef(home);
  useEffect(() => {
    if (pressed.current === home) return;
    pressed.current = home;
    if (page) back();
  }, [home]);
  // On a phone the list and the page replace each other: focus goes to the page's title, and back to the row.
  const row = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const was = useRef(page);
  useEffect(() => {
    if (was.current === page) return;
    was.current = page;
    if (compact) (page ? title : row).current?.focus();
  }, [page, compact]);
  const approvedAt = general.data?.approvedAt;

  // Without the switch nothing is read: said, or the tab (drawn from memory) would load for ever.
  if (career.isError && !career.data) return message('Could not load your resume.', { label: 'Try again', press: () => { void career.refetch(); } });

  return (
    <div ref={split.row} className="flex h-full min-h-0 bg-card">
      {!page && (
        <div className={cn('min-h-0 overflow-auto', compact ? 'flex-1' : 'shrink-0 border-r')} style={compact ? undefined : { width: split.width }}>
          <button ref={row} type="button" aria-current={compact ? undefined : 'true'} onClick={pick}
            className={cn('block min-h-11 w-full border-b px-3.5 py-2.5 text-left text-sm', compact ? 'hover:bg-muted' : 'bg-accent')}>
            <span className="block font-semibold">General resume</span>
            <span className="block text-muted-foreground">Used when a job has none.{approvedAt && ` Changed ${dayOrToday(approvedAt)}`}</span>
          </button>
          <div className="px-3.5 py-4">
            <h2 className="text-base font-semibold">No optimized resumes yet</h2>
            <p className="mt-1 mb-3 text-sm text-muted-foreground">Open a job and press Create resume.</p>
            <Button className="h-11" onClick={onInbox}>Go to Inbox</Button>
          </div>
        </div>
      )}
      {!compact && <div {...split.handle} className={HANDLE} />}
      {(!compact || page) && <GeneralResume titleRef={title} onCareer={onCareer} onProfile={onProfile} onBack={page ? back : undefined} />}
    </div>
  );
}
