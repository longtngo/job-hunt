import { useEffect, useRef, useState } from 'react';
import { useCareer, useGeneralResume, useUndoWording, useWording } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { dayOrToday } from '@/lib/format';
import { toast } from '@/lib/messages';
import { HANDLE, useSplit } from '@/lib/resize';
import { focusRest } from '@/lib/return-focus';
import { useCompact } from '@/lib/use-compact';
import { useMounted } from '@/lib/use-mounted';
import { cn } from '@/lib/utils';
import { GeneralResume, message } from './GeneralResume';
import { WordingReview } from './WordingReview';
import { useWordingNews, WordingChip } from './WordingRow';

type Entry = { n?: number; jhResume?: boolean; jhWording?: boolean } | null;
const inHistory = () => !!(window.history.state as Entry)?.jhResume;
const inReview = () => !!(window.history.state as Entry)?.jhWording;
/** An entry of its own, so the browser's Back leaves what it opened. */
const push = (mark: { jhResume: true } | { jhWording: true }) => {
  const state = window.history.state as Entry;
  window.history.pushState({ ...state, n: (state?.n ?? 0) + 1, ...mark }, '');
};

/** The Resumes tab: the list, with the general resume beside it; on a phone the list, then the resume's own page. `onPage`: that page has the screen,
 * or the wording review has the window. */
export function ResumesPage({ onCareer, onProfile, onInbox, onPage, home = 0 }: { onCareer: () => void; /** To the contact the resume prints. */ onProfile: () => void; onInbox: () => void; onPage?: (page: boolean | 'window') => void; /** Counts the presses of this tab's own button: each goes back to the list. */ home?: number }) {
  const compact = useCompact();
  const career = useCareer();
  const general = useGeneralResume(career.data?.on === true);
  const split = useSplit('resumes');
  // A phone's page stands on a history entry of its own (as a Settings page does), so the browser's Back returns to the list.
  const [open, setOpen] = useState(inHistory);
  const [review, setReview] = useState(inReview);
  useEffect(() => {
    const pop = () => {
      // On a phone Back closes an open sheet first: the app puts the entry back, so the page under the sheet stays as it is.
      if (compact && document.querySelector('[role="dialog"][data-state="open"]')) return;
      setOpen(inHistory());
      setReview(inReview());
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, [compact]);
  const page = compact && open;
  useEffect(() => { onPage?.(review ? 'window' : page); }, [page, review]);
  useEffect(() => () => onPage?.(false), []);
  const pick = () => {
    if (!compact) return;
    push({ jhResume: true });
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

  const on = career.data?.on === true;
  const wording = useWording(review || on);
  const openReview = () => { push({ jhWording: true }); setReview(true); };
  useWordingNews(on ? wording.data : undefined, review, openReview);
  // Safe to call when it is closed already (Back pressed while an Approve was out): it then goes nowhere.
  const closeReview = () => { if (inReview()) window.history.back(); else setReview(false); };
  // The toast and its Undo are kept here: the window is gone when Undo is pressed.
  const undo = useUndoWording();
  const mounted = useMounted();
  const approved = () => {
    closeReview();
    toast('Approved.', { undo: { said: 'Approve undone.', failed: "Couldn't undo the approval.", run: () => undo.mutateAsync().then(() => { if (mounted.current) openReview(); }) } });
  };
  const reviewed = useRef(review);
  useEffect(() => {
    if (reviewed.current === review) return;
    reviewed.current = review;
    // The page's title (GeneralResume's), else the app's heading.
    if (!review) focusRest();
  }, [review]);

  // Without the switch nothing is read: said, or the tab (drawn from memory) would load for ever.
  if (career.isError && !career.data) return message('Could not load your resume.', { label: 'Try again', press: () => { void career.refetch(); } });

  if (review) return <WordingReview onClose={closeReview} onApproved={approved} />;

  return (
    <div ref={split.row} className="flex h-full min-h-0 bg-card">
      {!page && (
        <div className={cn('min-h-0 overflow-auto', compact ? 'flex-1' : 'shrink-0 border-r')} style={compact ? undefined : { width: split.width }}>
          <button ref={row} type="button" aria-current={compact ? undefined : 'true'} onClick={pick}
            className={cn('block min-h-11 w-full border-b px-3.5 py-2.5 text-left text-sm', compact ? 'hover:bg-muted' : 'bg-accent')}>
            <span className="flex items-center justify-between gap-2 font-semibold">General resume{on && general.data?.state === 'ready' && <WordingChip view={wording.data} />}</span>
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
      {(!compact || page) && <GeneralResume titleRef={title} onCareer={onCareer} onProfile={onProfile} onInbox={onInbox} onReview={openReview} onBack={page ? back : undefined} />}
    </div>
  );
}
