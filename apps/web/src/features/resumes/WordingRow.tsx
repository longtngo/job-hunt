import { useEffect, useLayoutEffect, useRef, type FocusEvent } from 'react';
import { plural, WORDING_REFUSED, type WordingDraft, type WordingView } from '@jh/shared';
import { ApiError } from '@/api/client';
import { useWording, useWordingFind, useWordingStop } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { toast, unsay } from '@/lib/messages';
import { focusRest } from '@/lib/return-focus';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { isChecked } from './DraftDocument';

// The way in to the wording review from the Resumes page (backlog 247, the prototype's "button" version). All of it is here:
// GeneralResume and ResumesPage only give these pieces a place.

/** What is still to decide: a change neither checked nor put back to its old words, and a skill not answered. */
export const undecided = ({ changes, missing }: WordingDraft) => ({
  changes: changes.filter((c) => c.status === 'new' && !isChecked(c)).length,
  skills: missing.filter((m) => m.answer === null).length,
});

/** The refusals that only say the page was behind a search: what is read now says it. Any other 409 is shown. */
const BEHIND: string[] = [WORDING_REFUSED.finding, WORDING_REFUSED.notFinding];

/** The draft still up for review, also under a running search. An approved one is not: it is in the record already. */
const inReview = (view: WordingView | undefined) => ((view?.state === 'finding' ? view.under : view?.state) === 'ready' ? view!.draft : null);

/** The draft with suggestions waiting in it, which a new search would replace; null when there is none. */
export function waiting(view: WordingView | undefined): WordingDraft | null {
  const d = inReview(view);
  return d && (d.changes.length || d.missing.some((m) => m.answer === null)) ? d : null;
}
const size = (d: WordingDraft) => d.changes.length + undecided(d).skills;
/** The one "to check" count: the list's chip, Review and the question before a new search. */
const toCheck = (d: WordingDraft) => { const { changes, skills } = undecided(d); return changes + skills; };
/** "2 wording suggestions and 1 skill"; empty when there is neither. */
const counted = ({ changes, skills }: ReturnType<typeof undecided>) => [changes && plural(changes, 'wording suggestion'), skills && plural(skills, 'skill')].filter(Boolean).join(' and ');
export const goneText = (n: number) => (n === 1 ? '1 suggestion was for a line you changed since; removed.' : `${n} suggestions were for lines you changed since; removed.`);

const spin = <span aria-hidden className="mr-1.5 inline-block size-3.5 flex-none animate-spin rounded-full border-2 border-current border-t-transparent align-[-2px]" />;
const chip = (text: React.ReactNode, tone = 'bg-mid-soft text-mid') => <span className={cn('flex-none rounded-full px-2 py-px text-xs font-semibold whitespace-nowrap', tone)}>{text}</span>;

/** The general resume's chip in the list. */
export function WordingChip({ view }: { view: WordingView | undefined }) {
  if (view?.state === 'finding') return chip(<>{spin}Finding…</>, 'bg-muted');
  if (view?.state === 'failed') return chip('Failed');
  const d = waiting(view);
  if (!d) return null;
  const n = toCheck(d);
  return chip(n ? `${n} to check` : 'To approve');
}

const NEWS = 'wording-ready';
/** Says that a search has landed, unless the review is open. */
export function useWordingNews(view: WordingView | undefined, reviewing: boolean, onReview: () => void) {
  const was = useRef(view?.state);
  const review = useRef(onReview);
  review.current = onReview;
  useEffect(() => {
    const before = was.current;
    was.current = view?.state;
    // A search that failed or was stopped leaves the old draft ready, with an error.
    if (before !== 'finding' || view?.state !== 'ready' || view.error !== null || reviewing) return;
    const d = waiting(view);
    if (!d) return;
    const n = size(d);
    // Background news: it waits behind a message that still offers Undo.
    toast(`${plural(n, 'new suggestion')} ${n === 1 ? 'is' : 'are'} ready.`, { id: NEWS, waits: true, action: { label: 'Review', onClick: () => review.current() } });
  }, [view?.state]);
  useEffect(() => { if (reviewing) unsay(NEWS); }, [reviewing]);
  useEffect(() => () => unsay(NEWS), []);
}

/** The pieces the general resume's page draws: `button` beside Download (on a phone, beside Approve), `line` under the status,
 * `below` under the resume (phone only). `asIs`: suggestions wait, so the page's own Approve is without them. */
export function useWordingRow({ on, onReview, onInbox }: { on: boolean; onReview: () => void; onInbox: () => void }) {
  const compact = useCompact();
  const wording = useWording(on);
  const find = useWordingFind();
  const stop = useWordingStop();
  const view = on ? wording.data : undefined;

  // A state change that takes the focused button away gives the focus to the line that says what happened.
  const held = useRef<HTMLElement | null>(null);
  // Focus the person takes away is theirs. One a removal takes away is kept here: the button is gone by then.
  const hold = {
    onFocus: (e: FocusEvent<HTMLElement>) => { held.current = e.currentTarget; },
    // Another browser tab blurs it too, and leaves it the focused element.
    onBlur: (e: FocusEvent<HTMLElement>) => { if (e.currentTarget.isConnected && document.activeElement !== e.currentTarget) held.current = null; },
  };
  useLayoutEffect(() => {
    if (!held.current || held.current.isConnected) return;
    held.current = null;
    if (document.activeElement !== document.body) return;
    // The last one: the state's own line, under an error or a note.
    const status = [...document.querySelectorAll<HTMLElement>('[data-wording-line]')].at(-1);
    if (status) status.focus();
    else focusRest();
  });

  const refetch = () => { void wording.refetch(); };
  const refusedBy = (write: { reset: () => void }) => ({ onError: (e: Error) => { if (e instanceof ApiError && e.status === 409 && BEHIND.includes(e.message)) write.reset(); refetch(); } });
  const search = () => { stop.reset(); find.mutate(undefined, refusedBy(find)); };
  const halt = () => { find.reset(); stop.mutate(undefined, refusedBy(stop)); };

  const draft = waiting(view);
  const finding = view?.state === 'finding';
  const noMatches = !!view?.needsMatches && !draft && !finding;
  const height = 'compact:h-11';
  // Every button has its own key, so none is turned into another under a finger or the focus.
  const replace = (label: string) => (
    <ConfirmButton key={label} {...hold} size="default" className={height} label={label} confirmLabel={toCheck(draft!) ? `Replace ${toCheck(draft!)} to check?` : 'Replace your suggestions?'} disabled={find.isPending} onConfirm={search} />
  );
  const review = (count: boolean) => {
    const { changes, skills } = undecided(draft!);
    const left = counted({ changes, skills });
    return (
      <Button key="review" {...hold} className={height} aria-label={`Review${count && left ? ` ${toCheck(draft!)}` : ''}: ${left || 'all checked'}`} onClick={onReview}>
        Review{count && !!left && <span className="rounded-full bg-primary-foreground px-1.5 text-xs font-bold text-primary">{toCheck(draft!)}</span>}
      </Button>
    );
  };

  let button: React.ReactNode = null;
  if (noMatches) button = <Button key="inbox" {...hold} variant="outline" className={height} onClick={onInbox}>Go to Inbox</Button>;
  else if (draft && !finding) button = compact ? review(true) : replace('Improve wording');
  else if (view) button = <Button key="improve" {...hold} variant="outline" className={cn(height, 'min-[840px]:min-w-33')} disabled={finding || find.isPending} onClick={search}>Improve wording</Button>;

  const row = (key: string, text: React.ReactNode, o: { alert?: boolean; before?: React.ReactNode; after?: React.ReactNode } = {}) => (
    <div key={key} className="flex flex-none items-center gap-3 border-b px-4 py-2 text-sm compact:px-3">
      {o.before}
      <p data-wording-line tabIndex={-1} role={o.alert ? 'alert' : 'status'} className="min-w-0 flex-1 wrap-anywhere outline-none">{text}</p>
      {o.after}
    </div>
  );
  const again = (press: () => void) => <Button key="retry" {...hold} variant="outline" className={height} disabled={find.isPending} onClick={press}>Try again</Button>;

  let main: React.ReactNode = null;
  const stopped = view?.error === 'Stopped.';
  const failure = view?.error && !stopped ? view.error : null;
  const kept = inReview(view);
  const removed = kept?.removed ?? 0;
  // Nothing left to approve, but an answered skill can still be taken back in the review.
  const back = !draft && !finding && !!kept?.missing.length && !kept.changes.length && (
    <Button key="back" {...hold} variant="outline" className={height} onClick={onReview}>Review</Button>
  );
  if (noMatches) main = row('main', 'Better wording needs skill checks. Press Match my skills on a job.', { after: back });
  else if (finding) {
    const n = draft ? size(draft) : 0;
    main = row('main', <>{spin}{draft ? `Finding words. Your ${n === 1 ? 'suggestion stays' : `${n} suggestions stay`} until then.` : 'Finding words jobs ask for…'}</>,
      { before: <Button key="stop" {...hold} variant="outline" className={height} disabled={stop.isPending} onClick={halt}>Stop</Button> });
  } else if (draft) {
    const left = counted(undecided(draft));
    // On a phone, Review stands beside Approve and says the count.
    main = !compact && row('main', left ? <><strong>{left}</strong> to check</> : 'All checked. Approve them in the review.', { after: review(false) });
  } else if (view?.state === 'stopped' || stopped) main = row('main', 'Stopped. Nothing was changed.', { after: back });
  else if (view?.state === 'ready' && !failure && !removed) {
    // Words to reword were found and no change came out of it: the checks dropped them.
    main = row('main', view.draft?.terms.some((t) => t.group === 'worded') && !view.draft.changes.length ? 'No wording fixes passed the checks.' : 'No wording fixes. Your resume uses the words jobs ask for.', { after: back });
  } else if (view?.state === 'none') main = row('main', 'Improve wording uses one Claude call.');

  const refused = find.error ?? stop.error;
  const line = (
    <>
      {on && wording.isError && !view && row('load', 'Could not load your suggestions.', { alert: true, after: again(refetch) })}
      {/* With suggestions waiting, a new search goes through the button that asks first. */}
      {failure && row('failure', failure, { alert: true, after: !draft && !noMatches && <>{!main && back}{again(search)}</> })}
      {draft && stopped && row('stopped', 'Stopped. Your suggestions are as they were.')}
      {refused && row('refused', refused.message, { alert: true })}
      {removed > 0 && row('removed', goneText(removed), { after: !main && !failure && back })}
      {main}
    </>
  );
  const below = compact && draft && !finding && <div className="flex flex-none justify-center pt-2">{replace('Search again')}</div>;
  return { asIs: !!draft, button, line, below };
}
