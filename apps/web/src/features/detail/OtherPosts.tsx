import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Building2Icon, ChevronDown, ChevronRight, ExternalLinkIcon, PlusIcon, Undo2Icon, XIcon } from 'lucide-react';
import { copy, type JobDetail, type JobsData, type LinkResult, type OtherPost } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/api/client';
import { usePostRemoved, useRun, useUndoLink } from '@/api/hooks';
import { useAnswering } from '@/features/shared/DuplicateNote';
import { useTakeOut } from '@/features/shared/use-take-out';
import { linkNamed } from '@/lib/folded';
import { dayOrToday, isWeb, shortDate } from '@/lib/format';
import { focusAfterUndo } from '@/lib/return-focus';
import { readFold, saveFold } from '@/lib/folds';
import { useOwnRedraw, useRowGone } from '@/lib/too-soon';
import { AddLink } from './AddLink';
import { comparing, dropPost, removePost, restorePost, returned, returning, rowsOf, startWrite, useRemoved } from './other-posts';

const FOLDS = 'jh-detail-folds';
/** A control that takes a pressed one's place holds any press this long. */
const GUARD = { ms: 350, keys: true };
/** The heading is as tall with the fold button as without it. */
const LINE = 'flex min-h-9 items-center gap-1.5 max-[840px]:min-h-11';

/** The row of a link that was pasted again. */
const HERE = 'rounded-md bg-mid-soft px-2';

const INLINE = 'h-9 px-1 underline max-[840px]:h-11 max-[840px]:min-w-11';

/** A post's link, whose site it is and its title; `children` follow on the same line. */
function PostName({ item, children }: { item: OtherPost; children?: React.ReactNode }) {
  const { site, title, url } = item;
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 wrap-anywhere">
      {isWeb(url)
        ? <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 text-primary underline max-[840px]:min-h-11">{site}<ExternalLinkIcon aria-hidden className="size-3.5 shrink-0" /></a>
        : <span>{site}</span>}
      {item.employer && <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-px text-xs text-muted-foreground"><Building2Icon aria-hidden className="size-3" />{copy.otherPosts.employer}</span>}
      {title !== null && <span className="min-w-0 text-muted-foreground">{title}</span>}
      {children}
    </span>
  );
}

/** A link of yours folded into this job (backlog 289): when it was added, Compare, and Different job in the ×'s place. */
function FoldedPostRow({ item, folded, onCompare, onDifferent, found }: { found: boolean; item: OtherPost; folded: NonNullable<OtherPost['folded']>; onCompare: () => void; onDifferent: () => void }) {
  const answering = useAnswering();
  const { at, confidence, jobId } = folded;
  const differs = copy.folded.differentName(item.site);
  return (
    <li className={`flex min-h-9 items-center gap-2 max-[840px]:min-h-11 ${found ? HERE : ''}`}>
      <PostName item={item}>
        <span className="text-muted-foreground">{copy.folded.added(dayOrToday(at), confidence)}</span>
        <Button variant="link" className={INLINE} data-compare-link={jobId} aria-label={copy.folded.compareName(item.site)} onClick={onCompare}>{copy.folded.compare}</Button>
      </PostName>
      <Button variant="ghost" className="size-9 shrink-0 max-[840px]:size-11" disabled={answering} title={copy.folded.different} aria-label={differs} onClick={onDifferent}><Undo2Icon aria-hidden /></Button>
    </li>
  );
}

/** One post: its link and ×, or, once removed, the words and Undo in the same place. */
function Row({ item, removed, send, found }: { found: boolean; item: OtherPost; removed: boolean; send: (removed: boolean, onFail: () => void) => void }) {
  const li = useRef<HTMLLIElement>(null), act = useRef<HTMLButtonElement>(null), takeFocus = useRef(false);
  const [pressed, justPressed] = useOwnRedraw(GUARD);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    if (takeFocus.current) act.current?.focus();
    takeFocus.current = false;
  }, [removed]);
  const press = (e: React.MouseEvent<HTMLButtonElement>, to: boolean) => {
    if (justPressed(e)) return;
    if (to) setHeight(li.current!.getBoundingClientRect().height);
    takeFocus.current = true;
    pressed();
    // A refused write swaps the button back: focus goes with it only when it was in this row.
    send(to, () => { takeFocus.current = !!li.current?.contains(document.activeElement); });
  };
  const { site } = item;
  return (
    <li ref={li} className={`flex min-h-9 items-center gap-2 max-[840px]:min-h-11 ${found ? HERE : ''}`} style={{ minHeight: removed && height ? height : undefined }}>
      {removed ? (
        <>
          <span role="status" className="min-w-0 wrap-anywhere text-muted-foreground">{copy.otherPosts.removed(site)}</span>
          <Button key="undo" ref={act} variant="link" className={INLINE} aria-label={copy.otherPosts.undoName(site)} onClick={(e) => press(e, false)}>{copy.otherPosts.undo}</Button>
        </>
      ) : (
        <>
          <PostName item={item} />
          <Button key="x" ref={act} variant="ghost" className="size-9 max-[840px]:size-11" title={copy.otherPosts.notThis} aria-label={copy.otherPosts.notThisName(site)} onClick={(e) => press(e, true)}><XIcon aria-hidden /></Button>
        </>
      )}
    </li>
  );
}

/** The job's other posts of the same opening (backlog 85): folded to one line with their count, each with a link and "Not this job". */
export function OtherPosts({ d, onCompare, onMine }: { d: JobDetail; onCompare?: (copy: number) => void; /** This job became another post of one it was asked about. */ onMine?: (r: Extract<LinkResult, { state: 'linked' }>) => void }) {
  const view = d.otherPosts;
  const kept = useRemoved(d.id);
  const patch = usePostRemoved();
  const run = useRun();
  const qc = useQueryClient();
  // Back from a Compare the rows are open, whatever the fold says.
  const [folded, setFolded] = useState(() => !returning(d.id) && (readFold(FOLDS, 'otherPosts') ?? true));
  const takeOut = useTakeOut();
  const undoLink = useUndoLink();
  // The plus and its box (backlog 69); what was last said of a link, with its Undo; the row a pasted link is in already.
  const [adding, setAdding] = useState(false);
  const [told, setTold] = useState<{ text: string; change?: number } | null>(null);
  const [here, setHere] = useState<string | null>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const [boxed, justBoxed] = useOwnRedraw(GUARD);
  const [foldedJust, justFolded] = useOwnRedraw({ ms: GUARD.ms }); // pointer only: nothing takes the fold's place, and a held key is meant
  const [triedAgain, justTried] = useOwnRedraw(GUARD);
  // A folded row that goes brings the next one up: its × takes no second press meant for the arrow.
  const justLeft = useRowGone((view?.items ?? []).flatMap((i) => (i.folded ? [i.urlKey] : [])), GUARD);
  const section = useRef<HTMLElement>(null), heading = useRef<HTMLHeadingElement>(null);
  /** The heading's place on screen before a fold or unfold. */
  const was = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const before = was.current, s = section.current, h = heading.current;
    was.current = undefined;
    const scroller = s?.closest('[data-job-scroll]');
    if (before === undefined || !s || !h || !scroller) return;
    s.style.minHeight = '';
    const off = () => h.getBoundingClientRect().top - before;
    scroller.scrollTop += off();
    // The page ends before the heading is back: the section holds the height that is short, until the next fold.
    const short = off();
    if (short > 0) {
      s.style.minHeight = `${s.offsetHeight + short}px`;
      scroller.scrollTop += short;
    }
  }, [folded]);

  // After the job's own layout effects, which put focus on its title.
  useEffect(() => {
    const back = returning(d.id);
    if (!back || !view) return;
    returned();
    const to = back.on === 'compare' ? section.current?.querySelector<HTMLElement>(`[data-compare-link="${back.copy}"]`) : null;
    (to ?? heading.current)?.focus();
  }, []);

  // A link of another job has no list of its own.
  if (!view || (d.foldedInto && !view.items.length)) return null;
  const rows = rowsOf(view.items, kept);
  const unfold = () => { setFolded(false); saveFold(FOLDS, 'otherPosts', false); };
  const closeBox = (to?: HTMLElement | null) => { setAdding(false); setHere(null); (to ?? plus.current)?.focus(); };
  const openBox = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (justBoxed(e)) return;
    boxed();
    if (adding) return closeBox();
    setAdding(true);
    if (told && !told.change) setTold(null);
    unfold();
  };
  const undoIt = (change: number) => {
    heading.current!.focus();
    undoLink.mutateAsync(change).then(() => setTold({ text: copy.links.undone }), (e: Error) => setTold({ text: `${copy.links.undoFailed} ${e.message}` }));
  };
  // Posts found before stay through a later search: its line shows with them, above the rows.
  const line = !rows.length || !folded;
  const fold = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (justFolded(e)) return;
    if (e.detail > 0) foldedJust();
    was.current = heading.current!.getBoundingClientRect().top;
    setFolded(!folded);
    saveFold(FOLDS, 'otherPosts', !folded);
  };
  const send = (item: OtherPost, index: number) => (removed: boolean, onFail: () => void) => {
    const { urlKey } = item;
    const set = (to: boolean) => (to ? removePost(d.id, item, index) : restorePost(d.id, urlKey));
    const write = startWrite(d.id, urlKey, removed);
    set(removed);
    // Not mutate's callbacks: only the last call's run, and two rows may be out at once.
    // The app's own message says what went wrong.
    patch.mutateAsync({ id: d.id, urlKey, removed }).then(
      write.took,
      async (e: unknown) => {
        const read = () => qc.invalidateQueries({ queryKey: ['job', d.id] });
        // Refused (404, 409): the list is the server's, so read the job again and forget the kept row.
        if (e instanceof ApiError && (e.status === 404 || e.status === 409)) {
          await read();
          // Asked after the read: a press made during it counts too.
          if (!write.newest()) return;
          onFail();
          write.forget();
          dropPost(d.id, urlKey);
        } else {
          // Anything else says nothing about the server's list: the row goes back, keeping its Undo.
          void read();
          if (!write.newest()) return;
          onFail();
          set(write.taken());
        }
      },
    );
  };
  const different = (item: OtherPost, copyId: number) => {
    heading.current!.focus();
    // By a query, not the ref: the Undo may come after this view has gone and another is up.
    // The link's own name, as Filtered's arrow says it; the job's only while the list has not brought it.
    const link = qc.getQueryData<JobsData>(['jobs'])?.folded?.find((l) => l.jobId === copyId);
    const named = link ? linkNamed(link) : { id: copyId, company: d.company, companySource: d.companySource, via: d.via, url: item.url, title: item.title ?? d.title };
    void takeOut(named, copy.folded.linkBack,
      (back) => focusAfterUndo(() => document.querySelector<HTMLElement>(`[data-job-view="${d.id}"] [data-other-posts] h3`) ?? document.querySelector<HTMLElement>(`article[data-job-id="${copyId}"]`), back));
  };
  const tryAgain = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (justTried(e)) return;
    triedAgain();
    run.mutate({ id: d.id, kind: 'posts' });
    heading.current!.focus();
  };
  const Chevron = folded ? ChevronRight : ChevronDown;
  return (
    <section ref={section} data-other-posts className="mt-3">
      <div className="flex items-center gap-1">
      <h3 ref={heading} tabIndex={-1} className={`${LINE} min-w-0 flex-1 font-semibold`}>
        {rows.length ? (
          <button type="button" aria-expanded={!folded} className={`${LINE} w-full cursor-pointer rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50`} onClick={fold}>
            <Chevron aria-hidden className="size-4" />{copy.otherPosts.title}<span className="font-normal text-muted-foreground tabular-nums">{rows.filter((r) => !r.removed).length}</span>
          </button>
        ) : (
          <>{view.state === 'loading' && <ChevronDown aria-hidden className="size-4" />}{copy.otherPosts.title}</>
        )}
      </h3>
      {!d.foldedInto && <Button ref={plus} variant="ghost" className="size-9 shrink-0 max-[840px]:size-11" title={copy.links.add} aria-label={copy.links.add} aria-expanded={adding} onClick={openBox}><PlusIcon aria-hidden /></Button>}
      </div>
      {told && <p role="status" className="text-muted-foreground wrap-anywhere">{told.text}{told.change !== undefined && <>{' '}<Button variant="link" className={INLINE} disabled={undoLink.isPending} onClick={() => undoIt(told.change!)}>{copy.otherPosts.undo}</Button></>}</p>}
      {adding && <AddLink d={d} onClose={() => closeBox()} onHere={setHere}
        onNot={() => { setTold({ text: copy.links.notAdded }); closeBox(); }}
        onMine={(r) => { closeBox(); onMine?.(r); }}
        onAdded={(r, text) => { setTold({ text, change: r.change }); closeBox(heading.current); unfold(); }} />}
      {view.state === 'loading' && line && (
        <>
          <p role="status" className="text-muted-foreground">{copy.otherPosts.loading}</p>
          {!rows.length && <div aria-hidden className="grid gap-2 py-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-5 w-3/5" />)}</div>}
        </>
      )}
      {view.state === 'error' && line && (
        <p>
          {copy.otherPosts.error}{' '}
          <Button variant="link" className="h-auto p-0 align-baseline underline compact:relative compact:after:absolute compact:after:-inset-x-1 compact:after:-inset-y-3" onClick={tryAgain}>{copy.otherPosts.tryAgain}</Button>
        </p>
      )}
      {view.state === 'done' && !rows.length && <p className="text-muted-foreground">{copy.otherPosts.none(shortDate(view.searchedAt!))}</p>}
      {!folded && !!rows.length && (
        <ul onClickCapture={(e) => {
          const b = (e.target as Element).closest('button, a');
          if (!b || !justLeft({ detail: e.detail, currentTarget: b })) return;
          e.preventDefault();
          e.stopPropagation();
        }}>
          {rows.map(({ item, removed }, i) => (item.folded
            ? <FoldedPostRow key={item.urlKey} item={item} found={here === item.urlKey} folded={item.folded} onCompare={() => { comparing(d.id, item.folded!.jobId); onCompare?.(item.folded!.jobId); }} onDifferent={() => different(item, item.folded!.jobId)} />
            : <Row key={item.urlKey} item={item} found={here === item.urlKey} removed={removed} send={send(item, i)} />))}
        </ul>
      )}
    </section>
  );
}
