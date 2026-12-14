import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { BREAKDOWN_KEYS, copy, type JobSummary, type RejectedEntry } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useMoveBack, useOkRejected, useUndoMoveBack, useUndoOk } from '@/api/hooks';
import { companyLabel, jobInSentence, shortDate } from '@/lib/format';
import { focusAfterUndo } from '@/lib/return-focus';
import { MetaLine, NewChip } from '@/features/shared/MetaLine';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { CardScores, useCardDraft } from './CardScores';

export interface RejectedProps {
  /** Already limited to the jobs shown (the filter, archived jobs). */
  entries: RejectedEntry[];
  jobs: JobSummary[];
  /** The user's auto-dismiss line now. */
  line: number;
  onOpen: (id: number) => void;
  /** Where the Undo status lines go: the Inbox's, which outlives this section (a filter hides it with its last card). Without it, here. */
  say?: (text: string) => void;
}

const PAGE = 10;
const MORE = 20;
const UNDO_MS = 6000;
const HEADING = '#inbox-rejected';
const cardSel = (jobId: number) => `section[aria-labelledby="inbox-rejected"] article[data-job-id="${jobId}"]`;

/** Where focus goes once `from` has left the page: what `to` finds then (it runs after the refetch), else nothing. */
type Leaving = { from: Element; to: () => HTMLElement | null };

/** Jobs a below-the-line dismissal moved to Done, last on the Inbox page. */
export function RejectedSection({ entries, jobs, line, onOpen, say: sayTo }: RejectedProps) {
  const ok = useOkRejected();
  const undoOk = useUndoOk();
  const [shown, setShown] = useState(PAGE);
  const ref = useRef<HTMLElement>(null);
  // The control acted from goes with the list's refetch and its focus falls to <body>; then focus goes where `to` says. Left alone when the
  // user put focus somewhere since; a failed request leaves its control on the page, so nothing moves.
  const leaving = useRef<Leaving | null>(null);
  const focusAt = useRef<number | null>(null);
  useEffect(() => {
    const l = leaving.current;
    if (l && !l.from.isConnected) {
      leaving.current = null;
      if (document.activeElement === document.body) l.to()?.focus();
    }
    if (focusAt.current != null) {
      ref.current?.querySelectorAll<HTMLElement>('article')[focusAt.current]?.focus();
      focusAt.current = null;
    }
  });
  const heading = () => ref.current?.querySelector<HTMLElement>(HEADING) ?? null;
  const okBtn = (jobId: number) => ref.current?.querySelector<HTMLElement>(`article[data-job-id="${jobId}"] [data-ok]`) ?? null;

  const cards = entries.flatMap((e) => {
    const job = jobs.find((j) => j.id === e.jobId);
    return job ? [{ e, job }] : [];
  });
  const n = entries.length;
  const sameLine = entries.every((e) => e.below === line);
  const list = cards.slice(0, shown);

  // Returns what a failed request calls: its control stays, and a later refetch that takes it away is not this action's doing.
  const leave = (l: Leaving) => {
    leaving.current = l;
    return () => { if (leaving.current === l) leaving.current = null; };
  };
  // A card leaving: focus its next card's OK, else the previous card's, else the heading; the target is picked now, before the request.
  const gone = (jobId: number) => {
    const from = ref.current?.querySelector(`article[data-job-id="${jobId}"]`);
    const i = list.findIndex((c) => c.job.id === jobId);
    const to = list[i + 1] ?? list[i - 1];
    return from ? leave({ from, to: () => (to && okBtn(to.job.id)) || heading() }) : () => undefined;
  };

  // OK all and the cards' own requests exclude each other: a card's OK during OK all would be a 409 and a second toast. Refs, not
  // isPending (the last render's): two presses a few ms apart both see it false; `cardsOut` renders OK all inert.
  const okAllBusy = useRef(false);
  const cardsBusy = useRef(0);
  const [cardsOut, setCardsOut] = useState(0);
  const begin = () => {
    if (okAllBusy.current) return false;
    setCardsOut(++cardsBusy.current);
    return true;
  };
  const end = () => setCardsOut(--cardsBusy.current);
  // A toast's Undo is a request like a card's, and OK all waits for it. Pressed while OK all is out, it is sent once OK all settles
  // (either way), so the press is never lost; a status line says it waits, and says when the job is back. Focus is decided from the
  // press: the card at `sel` takes it once back, unless the user moved it since (OK all's own landing on the heading is not a move).
  const waiting = useRef<(() => void)[]>([]);
  const [said, setSaid] = useState('');
  const say = sayTo ?? setSaid;
  const undoing = (sel: string, send: () => Promise<unknown>, back: string) => () => {
    const run = () => {
      begin();
      const p = send();
      p.then(end, end);
      return p;
    };
    const queued = okAllBusy.current;
    const p = queued ? new Promise<unknown>((ok, no) => waiting.current.push(() => void run().then(ok, no))) : run();
    say(queued ? copy.rejected.undoWaits : '');
    p.then(() => say(back), () => say(''));
    focusAfterUndo(sel, p, () => [heading()]);
  };
  const okAll = (btn: HTMLElement) => {
    if (okAllBusy.current || cardsBusy.current) return;
    okAllBusy.current = true;
    const items = entries.map(({ jobId, eventId }) => ({ jobId, eventId }));
    const stay = leave({ from: btn, to: heading });
    ok.mutateAsync({ items }).then(
      () => toast(copy.rejected.okAllToast(items.length), { duration: UNDO_MS, action: { label: 'Undo', onClick: undoing(cardSel(items[0].jobId), () => undoOk.mutateAsync({ items }), copy.rejected.undoBackAll(items.length)) } }),
      stay,
    ).finally(() => {
      okAllBusy.current = false;
      for (const run of waiting.current.splice(0)) run();
    });
  };

  return (
    <section ref={ref} aria-labelledby="inbox-rejected" data-focus-group className="mt-6 first:mt-0">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id="inbox-rejected" tabIndex={-1} className="text-lg font-semibold outline-none">{copy.rejected.title}</h2>
        <span className="text-sm text-muted-foreground">{copy.rejected.header(n, sameLine ? line : null)}</span>
        {n > 1 && <Button size="sm" variant="outline" disabled={ok.isPending || cardsOut > 0} onClick={(e) => okAll(e.currentTarget)}>{copy.rejected.okAll(n)}</Button>}
      </div>
      <p className="mb-2.5 text-xs text-muted-foreground">{n ? copy.rejected.hint : copy.rejected.empty(line)}</p>
      {!sayTo && <p role="status" className="sr-only">{said}</p>}
      {list.map(({ e, job }) => <RejectedCard key={job.id} entry={e} job={job} line={line} onOpen={onOpen} onGone={() => gone(job.id)} held={ok.isPending} begin={begin} end={end} undoing={undoing} />)}
      {cards.length > shown && (
        <Button variant="outline" onClick={() => { focusAt.current = shown; setShown(shown + MORE); }}>{copy.rejected.more(Math.min(MORE, cards.length - shown))}</Button>
      )}
    </section>
  );
}

interface RejectedCardProps {
  entry: RejectedEntry;
  job: JobSummary;
  line: number;
  onOpen: (id: number) => void;
  /** Called before OK or Not right is sent: this card will leave. Returns what to call if it stays (the request failed). */
  onGone: () => () => void;
  /** The section's OK all is out: this card's buttons are inert. */
  held: boolean;
  /** Asks the section to send a request (false while OK all is out); `end` once it settles. */
  begin: () => boolean;
  end: () => void;
  /** A toast's Undo, sent through the section's exclusion. */
  undoing: (sel: string, send: () => Promise<unknown>, back: string) => () => void;
}

/** One rejected job: OK clears it from the list, Not right moves it back to To decide; each toasts with an Undo. */
function RejectedCard({ entry: e, job: j, line, onOpen, onGone, held, begin, end, undoing }: RejectedCardProps) {
  const ok = useOkRejected();
  const undoOk = useUndoOk();
  const back = useMoveBack(j.id);
  const undoBack = useUndoMoveBack();
  const [editing, setEditing] = useState(false);
  // The editor's draft lives here: the tile shows its live overall in the same render.
  const ed = useCardDraft(editing ? j.id : null);
  const change = useRef<HTMLButtonElement>(null);
  const busy = useRef(false);
  const [out, setOut] = useState(false);
  const inert = out || held;
  // One request per card at a time: a second press, on any of OK, Not right or the editor's Save, before the first settles sends nothing
  // (one toast per press). mutateAsync, as Inbox's I applied: it settles after the list refetched, so a card that leaves is gone by then.
  // `done` (OK, Not right, Save and move): the card leaves and toasts with Undo. Returns the request, or undefined when refused.
  const act = (send: () => Promise<unknown>, done?: { text: string; undo: () => Promise<unknown> }) => {
    if (busy.current || !begin()) return undefined;
    busy.current = true;
    setOut(true);
    const stay = done ? onGone() : undefined;
    const p = send();
    p.then(
      () => done && toast(done.text, { duration: UNDO_MS, action: { label: 'Undo', onClick: undoing(cardSel(j.id), done.undo, copy.rejected.undoBack(name)) } }),
      () => stay?.(), // OK and Not right: the MutationCache toasts; the editor shows its own error
    ).finally(() => { busy.current = false; setOut(false); end(); });
    return p;
  };
  const items = [{ jobId: j.id, eventId: e.eventId }];
  const name = jobInSentence(j, true);
  const undoMove = () => undoBack.mutateAsync(j.id);
  const closeEditor = () => { setEditing(false); ed.reset(); change.current?.focus(); };
  // The tile's word (ui-spec): "yours" only when all six criteria are rated. The live overall's own `yours` reads a saved overall as
  // all yours with nothing rated, so the editing branch gates on its rated count like the rest.
  const tile = editing && ed.overall ? { ...ed.overall, yours: ed.overall.rated === BREAKDOWN_KEYS.length } : { score: j.score, yours: j.ratedByYou === BREAKDOWN_KEYS.length };
  const live = editing ? ed.overall?.score ?? null : null;
  const following = live != null && live.toFixed(1) !== e.score.toFixed(1);
  // The reason is green once the live score clears the line: a red box saying "now clears" would contradict itself.
  const liveClears = following && Number(live.toFixed(1)) >= line;

  return (
    <article
      data-job-id={j.id}
      tabIndex={0}
      onClick={() => onOpen(j.id)}
      onKeyDown={(k) => {
        // preventDefault: the panel opens and focuses its status menu within this keydown, and the Enter's keypress would click it open.
        if (k.target === k.currentTarget && k.key === 'Enter') { k.preventDefault(); onOpen(j.id); }
      }}
      className="mb-2 grid cursor-pointer grid-cols-[60px_minmax(0,1fr)_auto] overflow-hidden rounded-lg border bg-card hover:border-primary/45 max-[700px]:grid-cols-[52px_minmax(0,1fr)] max-sm:[&_button]:min-h-10"
    >
      <ScoreTile score={tile.score} yours={tile.yours} className="text-[21px]" />
      <div className="min-w-0 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 truncate font-semibold">{companyLabel(j)}</div>
          {j.isNew && <NewChip />}
        </div>
        <div className="text-[13px]">{j.title}</div>
        <MetaLine job={j} days={copy.rejected.movedOn(shortDate(e.at))} outcome={false} />
        <div data-reason className={cn('mt-1.5 rounded-md px-2 py-1 text-[12.5px]', liveClears ? 'bg-hi-soft text-hi' : 'bg-lo-soft text-lo')}>{following ? copy.rejected.liveReason(live, line) : copy.rejected.reason(e.score, e.below, e.refresh, e.below !== line)}</div>
      </div>
      <div className="flex flex-col items-end justify-between gap-2 px-3.5 py-2.5 max-[700px]:col-span-full max-[700px]:items-start max-[700px]:border-t" onClick={(c) => c.stopPropagation()}>
        <div className="flex flex-wrap justify-end gap-1.5">
          <Button size="sm" data-ok disabled={inert}
            onClick={() => act(() => ok.mutateAsync({ items }), { text: copy.rejected.okToast(name), undo: () => undoOk.mutateAsync({ items }) })}>
            {copy.rejected.ok}
          </Button>
          <Button size="sm" variant="outline" disabled={inert}
            onClick={() => act(() => back.mutateAsync({ eventId: e.eventId }), { text: copy.rejected.backToast(name), undo: undoMove })}>
            {copy.rejected.notRight}
          </Button>
        </div>
        <Button variant="link" size="sm" className="h-auto p-0 text-[13px] underline" ref={change} aria-expanded={editing} onClick={() => (editing ? closeEditor() : setEditing(true))}>{copy.rejected.change}</Button>
      </div>
      {editing && (
        <CardScores job={j} entry={e} line={line} onClose={closeEditor} inert={inert} ed={ed}
          send={(send, moves) => act(send, moves ? { text: copy.rejected.saveToast(name), undo: undoMove } : undefined)} />
      )}
    </article>
  );
}
