import { useEffect, useRef, useState } from 'react';
import { useApplyEnabled, useCareer, useGeneralResume, useJobResumes, useUndoWording, useWording } from '@/api/hooks';
import { dayOrToday } from '@/lib/format';
import { toast } from '@/lib/messages';
import { HANDLE, useSplit } from '@/lib/resize';
import { focusRest } from '@/lib/return-focus';
import { useCompact } from '@/lib/use-compact';
import { useMounted } from '@/lib/use-mounted';
import { cn } from '@/lib/utils';
import { GeneralResume, message } from './GeneralResume';
import { JobResumePage } from './JobResumePage';
import { listed, ResumeList } from './ResumeList';
import { applyOwn, applySays } from './status';
import { GeneralReview } from './WordingReview';
import { useWordingNews, WordingChip } from './WordingRow';

/** The row open: the general resume, or a job's by its id. */
type Picked = 'general' | number;
/** `jhResume` and `jhFind`: what the page shows, kept on the entry so a reload or a Back brings it. `jhPage`: the phone's page pushed it. */
type Entry = { n?: number; jhResume?: Picked; jhFind?: string; jhPage?: boolean; jhWording?: boolean } | null;
const entry = () => window.history.state as Entry;
const inHistory = () => entry()?.jhResume ?? null;
const keepHere = (marks: Partial<NonNullable<Entry>>) => { try { window.history.replaceState({ ...entry(), ...marks }, ''); } catch { /* Safari's limit: the screen is right */ } };
const inReview = () => !!(window.history.state as Entry)?.jhWording;
/** An entry of its own, so the browser's Back leaves what it opened. */
const push = (mark: { jhResume: Picked; jhPage: true } | { jhWording: true }) => {
  const state = window.history.state as Entry;
  window.history.pushState({ ...state, n: (state?.n ?? 0) + 1, ...mark }, '');
};

/** The Resumes tab: the list, with the resume picked in it beside it (the general one at first); on a phone the list, then the resume's own page. `onPage`: that page has the screen,
 * or the wording review has the window. */
export function ResumesPage({ onCareer, onProfile, onInbox, onOpenJob = () => undefined, onPage, home = 0 }: { onOpenJob?: (jobId: number) => void; onCareer: () => void; /** To the contact the resume prints. */ onProfile: () => void; onInbox: () => void; onPage?: (page: boolean | 'window') => void; /** Counts the presses of this tab's own button: each goes back to the list. */ home?: number }) {
  const compact = useCompact();
  const career = useCareer();
  const general = useGeneralResume(career.data?.on === true);
  const split = useSplit('resumes');
  // A phone's page stands on a history entry of its own (as a Settings page does), so the browser's Back returns to the list.
  const [open, setOpen] = useState<Picked | null>(inHistory);
  const [find, setFind] = useState(() => entry()?.jhFind ?? '');
  const [review, setReview] = useState(inReview);
  useEffect(() => {
    const pop = () => {
      // On a phone Back closes an open sheet first: the app puts the entry back, so the page under the sheet stays as it is.
      if (compact && document.querySelector('[role="dialog"][data-state="open"]')) return;
      setOpen(inHistory());
      setFind(entry()?.jhFind ?? '');
      setReview(inReview());
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, [compact]);
  const page = compact && open !== null;
  useEffect(() => { onPage?.(review ? 'window' : page); }, [page, review]);
  useEffect(() => () => onPage?.(false), []);
  const pick = (to: Picked) => {
    opened.current = to;
    if (compact) push({ jhResume: to, jhPage: true });
    else keepHere({ jhResume: to });
    setOpen(to);
  };
  const back = () => {
    if (entry()?.jhPage) return window.history.back();
    keepHere({ jhResume: undefined });
    setOpen(null);
  };
  const search = (q: string) => { setFind(q); keepHere({ jhFind: q }); };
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
  const opened = useRef<Picked | null>(open);
  const was = useRef(page);
  useEffect(() => {
    if (was.current === page) return;
    was.current = page;
    if (!compact) return;
    if (page) title.current?.focus();
    else (typeof opened.current === 'number' ? document.querySelector<HTMLElement>(`[data-resume-row="${opened.current}"]`) : row.current)?.focus();
  }, [page, compact]);
  const approvedAt = general.data?.approvedAt;
  const own = applyOwn(general.data, useApplyEnabled());
  const goes = [own === 'general' ? 'Apply for me sends this one.' : applySays(own, 'Apply for me sends'), approvedAt && `Changed ${dayOrToday(approvedAt)}`].filter(Boolean).join(' ');

  const on = career.data?.on === true;
  const jobs = useJobResumes(on);
  const picked = typeof open === 'number' ? (jobs.data && listed(jobs.data).find((r) => r.jobId === open)) : undefined;
  // The rows as they stood while the picked one was among them: its neighbour takes the focus when it goes.
  const order = useRef<number[]>([]);
  useEffect(() => { if (picked) order.current = [...document.querySelectorAll<HTMLElement>('[data-resume-row]')].map((el) => Number(el.dataset.resumeRow)); });
  // A resume deleted, or gone from the list, leaves its page.
  const gone = typeof open === 'number' && !!jobs.data && !picked;
  useEffect(() => {
    if (!gone) return;
    const at = order.current.indexOf(open as number);
    const next = at < 0 ? undefined : order.current[at + 1];
    opened.current = next ?? 'general';
    // Focus somewhere else is the person's: it stays.
    const held = document.activeElement;
    const lost = at >= 0 && (!held || held === document.body || !!held.closest('[data-resume-of]'));
    if (page) return back();
    back();
    if (lost) (next === undefined ? row.current : document.querySelector<HTMLElement>(`[data-resume-row="${next}"]`))?.focus();
  }, [gone]);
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

  if (review) return <GeneralReview onClose={closeReview} onApproved={approved} />;

  const generalRow = (
    <button ref={row} type="button" aria-current={!compact && typeof open !== 'number' ? 'true' : undefined} onClick={() => pick('general')}
      className={cn('block min-h-11 w-full border-b px-3.5 py-2.5 text-left text-sm', compact || typeof open === 'number' ? 'hover:bg-muted' : 'bg-accent')}>
      <span className="flex items-center justify-between gap-2 font-semibold">General resume{on && general.data?.state === 'ready' && <WordingChip view={wording.data} />}</span>
      {goes && <span className="block text-muted-foreground">{goes}</span>}
    </button>
  );
  return (
    <div ref={split.row} className="flex h-full min-h-0 bg-card">
      {!page && (
        <div className={cn('min-h-0 overflow-auto', compact ? 'flex-1' : 'shrink-0 border-r')} style={compact ? undefined : { width: split.width }}>
          <ResumeList general={generalRow} rows={jobs.data} failed={jobs.isError} onRetry={() => { void jobs.refetch(); }} picked={picked?.jobId ?? null} onPick={pick} find={find} onFind={search} onInbox={onInbox} />
        </div>
      )}
      {!compact && <div {...split.handle} className={HANDLE} />}
      {(!compact || page) && (picked ? <JobResumePage row={picked} titleRef={title} onOpenJob={onOpenJob} onBack={page ? back : undefined} />
        : typeof open !== 'number' && <GeneralResume titleRef={title} onCareer={onCareer} onProfile={onProfile} onInbox={onInbox} onReview={openReview} onBack={page ? back : undefined} />)}
    </div>
  );
}
