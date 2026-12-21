import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { BREAKDOWN_KEYS, copy, DUP_AUTO_DEFAULT, type DuplicateEntry, type DupAuto, type JobSummary, type RejectedEntry } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { UNDO_MS, useDupAnswer, useMoveBack, useOkRejected, useUndoDupAnswer, useUndoMoveBack, useUndoOk } from '@/api/hooks';
import { companyLabel, jobInSentence, shortDate } from '@/lib/format';
import { focusAfterUndo } from '@/lib/return-focus';
import { MetaLine, NewChip } from '@/features/shared/MetaLine';
import { ComparePosts, ConfTile, OtherLink, paren } from '@/features/shared/DuplicateNote';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { CardScores, useCardDraft } from './CardScores';
import { FoldButton, InboxSection, useFolded, firstNames } from './InboxSection';

export interface RejectedProps {
  /** Already limited to the jobs shown (the filter, archived jobs). */
  entries: RejectedEntry[];
  /** The copies the AI moved to Done, already limited like `entries`; missing on an older API. */
  duplicates?: DuplicateEntry[];
  /** The copies setting; none (not loaded) reads as on at 85. */
  dup?: DupAuto;
  jobs: JobSummary[];
  /** The user's auto-dismiss line now. */
  line: number;
  onOpen: (id: number) => void;
  /** Where the Undo status lines go: the Inbox's, which outlives this section (a filter hides it with its last card). Without it, here. */
  say?: (text: string) => void;
  /** Shows a learned rule on the Profile (the card's rule link). */
  onRule?: (ruleId: number) => void;
}

const PAGE = 10;
const MORE = 20;
const HEADING = '#inbox-rejected';
const DUP = 'inbox-rejected-dup';
const LOW = 'inbox-rejected-low';
const cardSel = (jobId: number) => `section[aria-labelledby="inbox-rejected"] article[data-job-id="${jobId}"]`;

/** Where focus goes once `from` has left the page: what `to` finds then (it runs after the refetch), else nothing. */
type Leaving = { from: Element; to: () => HTMLElement | null };

/** A card's data: a below-the-line dismissal (`e`) or a copy the AI moved (`d`). */
type Item = { job: JobSummary; e?: RejectedEntry; d?: DuplicateEntry };

/** The jobs moved to Done for you, last on the Inbox page: the copies the AI moved (Duplicates), then the below-the-line dismissals (Low score). */
export function RejectedSection({ entries, duplicates = [], dup = DUP_AUTO_DEFAULT, jobs, line, onOpen, onRule, say: sayTo }: RejectedProps) {
  const ok = useOkRejected();
  const undoOk = useUndoOk();
  const [shown, setShown] = useState({ dup: PAGE, low: PAGE });
  const ref = useRef<HTMLElement>(null);
  // The control acted from goes with the list's refetch and its focus falls to <body>; then focus goes where `to` says. Left alone when the
  // user put focus somewhere since; a failed request leaves its control on the page, so nothing moves.
  const leaving = useRef<Leaving | null>(null);
  const focusAt = useRef<{ group: string; i: number } | null>(null);
  const isFolded = useFolded();
  useEffect(() => {
    const l = leaving.current;
    if (l && !l.from.isConnected) {
      leaving.current = null;
      if (document.activeElement === document.body) l.to()?.focus();
    }
    if (focusAt.current != null) {
      ref.current?.querySelector(`[data-group="${focusAt.current.group}"]`)?.querySelectorAll<HTMLElement>('article')[focusAt.current.i]?.focus();
      focusAt.current = null;
    }
  });
  const heading = () => ref.current?.querySelector<HTMLElement>(HEADING) ?? null;
  const okBtn = (jobId: number) => ref.current?.querySelector<HTMLElement>(`article[data-job-id="${jobId}"] [data-ok]`) ?? null;

  // Copies first (the Duplicates group), then low scores; a copy shows only with the job it copies named.
  const dupCards = duplicates.flatMap((d): Item[] => { const job = jobs.find((j) => j.id === d.jobId); return job?.duplicateOf ? [{ job, d }] : []; });
  const lowCards = entries.flatMap((e): Item[] => { const job = jobs.find((j) => j.id === e.jobId); return job ? [{ job, e }] : []; });
  const cards = [...dupCards, ...lowCards];
  const n = cards.length;
  // Each group pages on its own, so ten waiting copies never hide the low scores below them; the headers keep the full counts.
  const dupShown = dupCards.slice(0, shown.dup);
  const list = [...dupShown, ...lowCards.slice(0, shown.low)];
  // "Show N more" of a group: N is that group's own remainder; focus goes to the group's first new card once it renders.
  const more = (key: 'dup' | 'low', total: number) => {
    const left = total - shown[key];
    return left > 0 && (
      <Button variant="outline" onClick={() => { focusAt.current = { group: key === 'dup' ? DUP : LOW, i: shown[key] }; setShown({ ...shown, [key]: shown[key] + MORE }); }}>{copy.rejected.more(Math.min(MORE, left))}</Button>
    );
  };

  // Returns what a failed request calls: its control stays, and a later refetch that takes it away is not this action's doing.
  const leave = (l: Leaving) => {
    leaving.current = l;
    return () => { if (leaving.current === l) leaving.current = null; };
  };
  // A card leaving: focus its next card's OK, else the previous card's, else the heading; the target is picked now, before the request.
  const gone = (jobId: number) => {
    const from = ref.current?.querySelector(`article[data-job-id="${jobId}"]`);
    const open = list.filter((c) => !isFolded(c.d ? DUP : LOW)); // a card in a folded group is not on the page: never a focus target
    const i = open.findIndex((c) => c.job.id === jobId);
    const to = open[i + 1] ?? open[i - 1];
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
    const items = cards.map(({ job, e, d }) => ({ jobId: job.id, eventId: (e ?? d)!.eventId })); // no `same`: OK all is not counted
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
    <InboxSection ref={ref} id="inbox-rejected" data-focus-group title={copy.rejected.title} count={n} summary={firstNames(cards.map(({ job }) => companyLabel(job)))} className="mt-6 first:mt-0"
      sub={<span className="text-sm text-muted-foreground">{n > 0 && copy.rejected.movedCount(n)}</span>}
      actions={n > 1 && <Button size="sm" variant="outline" disabled={ok.isPending || cardsOut > 0} onClick={(e) => okAll(e.currentTarget)}>{copy.rejected.okAll(n)}</Button>}>
      <p className="mb-2.5 text-xs text-muted-foreground">{copy.rejected.hint}</p>
      {!sayTo && <p role="status" className="sr-only">{said}</p>}
      {[
        { id: DUP, ...copy.rejected.duplicates(dupCards.length, dup.min), ...(!dup.enabled && { note: 'off' }), empty: dup.enabled ? copy.rejected.dupEmpty(dup.min) : copy.rejected.dupOff, shown: list.filter((c) => c.d), more: more('dup', dupCards.length) },
        { id: LOW, ...copy.rejected.lowScore(lowCards.length, line), empty: copy.rejected.lowEmpty(line), shown: list.filter((c) => c.e), more: more('low', lowCards.length) },
      ].map((g) => (
        <div key={g.id} role="group" aria-label={g.title} data-group={g.id}>
          <h3 className="mt-3 mb-1.5 text-sm font-semibold"><FoldButton id={g.id}>{g.title}</FoldButton> <small className="font-normal text-muted-foreground">{g.note}</small></h3>
          {isFolded(g.id) ? null : g.shown.length ? g.shown.map(({ e, d, job }) => <RejectedCard key={job.id} entry={e} dupEntry={d} jobs={jobs} job={job} line={line} onOpen={onOpen} onRule={onRule} onGone={() => gone(job.id)} held={ok.isPending} begin={begin} end={end} undoing={undoing} />)
            : <p className="rounded-lg border border-dashed bg-card px-3.5 py-3 text-sm text-muted-foreground">{g.empty}</p>}
          {!isFolded(g.id) && g.more}
        </div>
      ))}
    </InboxSection>
  );
}

interface RejectedCardProps {
  /** Exactly one of `entry` (below the line) and `dupEntry` (a copy the AI moved) is set. */
  entry?: RejectedEntry;
  dupEntry?: DuplicateEntry;
  jobs: JobSummary[];
  job: JobSummary;
  line: number;
  onOpen: (id: number) => void;
  onRule?: (ruleId: number) => void;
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

/** The learned rule that rejected a card: a link to its row when the rule still has one (a deleted or rewritten rule is plain text). */
function Cause({ rule: r, onRule }: { rule: NonNullable<RejectedEntry['rule']>; onRule?: (id: number) => void }) {
  const R = copy.rejected;
  const id = r.id;
  return (
    <div>
      <div>
        <b>{R.ruleLead}</b>{' '}
        {id !== null && onRule ? <button type="button" className="underline" onClick={(c) => { c.stopPropagation(); onRule(id); }}>{r.text}</button> : r.text}
        {r.why && R.ruleWhy(r.why)}{r.deleted && R.ruleDeleted}{R.capped}
      </div>
      {id !== null && <div className="text-[11.5px]">{R.ruleBacked(r.support, r.movedBack, r.min)}</div>}
    </div>
  );
}

/** One job moved to Done for you. A low score: OK clears it, Not right moves it back to To decide. A copy the AI moved: OK agrees, Same and Different answer it. Each toasts with an Undo. */
function RejectedCard({ entry: e, dupEntry: d, jobs, job: j, line, onOpen, onRule, onGone, held, begin, end, undoing }: RejectedCardProps) {
  const ok = useOkRejected();
  const undoOk = useUndoOk();
  const back = useMoveBack(j.id);
  const undoBack = useUndoMoveBack();
  const answer = useDupAnswer(j.id);
  const undoAnswer = useUndoDupAnswer(j.id);
  const [compare, setCompare] = useState(false);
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
  const eventId = (e ?? d)!.eventId;
  const items = [{ jobId: j.id, eventId, ...(d && { same: true as const }) }]; // OK on a copy is the user's agreement
  const name = jobInSentence(j, true);
  const undoMove = () => undoBack.mutateAsync(j.id);
  // Different (same false) and Same (same true) answer the move; the Undo names that move, so a later answer is never erased.
  const answerWith = (same: boolean, text: string) => act(() => answer.mutateAsync({ same, eventId }), { text, undo: () => undoAnswer.mutateAsync({ eventId }) });
  const orig = j.duplicateOf;
  const closeEditor = () => { setEditing(false); ed.reset(); change.current?.focus(); };
  // The tile's word (ui-spec): "yours" only when all six criteria are rated. The live overall's own `yours` reads a saved overall as
  // all yours with nothing rated, so the editing branch gates on its rated count like the rest.
  const tile = editing && ed.overall ? { ...ed.overall, yours: ed.overall.rated === BREAKDOWN_KEYS.length } : { score: j.score, yours: j.ratedByYou === BREAKDOWN_KEYS.length };
  const live = editing ? ed.overall?.score ?? null : null;
  const following = !!e && live != null && live.toFixed(1) !== e.score.toFixed(1);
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
      className="mb-2 grid cursor-pointer grid-cols-[60px_minmax(0,1fr)] overflow-hidden rounded-lg border bg-card hover:border-primary/45 max-[700px]:grid-cols-[52px_minmax(0,1fr)] max-sm:[&_button]:min-h-10"
    >
      {d ? <ConfTile kind="same" c={d.confidence} className="row-span-2 max-[700px]:row-span-1" /> : <ScoreTile score={tile.score} yours={tile.yours} className="row-span-2 text-[21px] max-[700px]:row-span-1" />}
      <div className="min-w-0 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 truncate font-semibold">{companyLabel(j)}</div>
          {j.isNew && <NewChip />}
        </div>
        <div className="text-[13px]">{j.title}</div>
        <MetaLine job={j} days={copy.rejected.movedOn(shortDate((e ?? d)!.at))} outcome={false} />
        {d ? (
          <div data-reason className="mt-1.5 rounded-md bg-accent px-2 py-1 text-[12.5px] wrap-anywhere text-primary">
            {copy.copies.sameAs(j.title !== null && j.title === orig?.title)} {orig && <OtherLink o={orig} onOpen={onOpen} />}{orig && paren(orig.history)}, {d.confidence}% sure
          </div>
        ) : e && (
          <div data-reason className={cn('mt-1.5 rounded-md px-2 py-1 text-[12.5px]', liveClears ? 'bg-hi-soft text-hi' : 'bg-lo-soft text-lo')}>{following ? copy.rejected.liveReason(live, line) : copy.rejected.reason(e.score, e.below, e.refresh, e.below !== line)}
            {e.rule && <Cause rule={e.rule} onRule={onRule} />}
            {!e.rule && e.dealbreaker && <div>{copy.rejected.userDealbreaker(e.dealbreaker)}</div>}
          </div>
        )}
      </div>
      <div className="col-start-2 flex flex-wrap items-center gap-1.5 px-3.5 pb-2.5 max-[700px]:col-span-full max-[700px]:border-t max-[700px]:pt-2.5" onClick={(c) => c.stopPropagation()}>
        <Button size="sm" data-ok disabled={inert}
          onClick={() => act(() => ok.mutateAsync({ items }), { text: copy.rejected.okToast(name), undo: () => undoOk.mutateAsync({ items: [{ jobId: j.id, eventId }] }) })}>
          {d ? copy.copies.same : copy.rejected.ok}
        </Button>
        {e ? (
          <>
          <Button size="sm" variant="outline" disabled={inert}
          onClick={() => act(() => back.mutateAsync({ eventId }), { text: copy.rejected.backToast(name), undo: undoMove })}>
          {copy.rejected.notRight}
        </Button>
          <Button variant="link" size="sm" className="ml-auto h-auto p-0 text-[13px] underline max-[700px]:ml-0" ref={change} aria-expanded={editing} onClick={() => (editing ? closeEditor() : setEditing(true))}>{copy.rejected.change}</Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="outline" disabled={inert} onClick={() => answerWith(false, copy.rejected.backToast(name))}>{copy.copies.different}</Button>
            <span className="ml-auto flex items-center gap-3 max-[700px]:ml-0 max-[700px]:w-full">
              <Button variant="link" size="sm" className="h-auto p-0 text-[13px] underline" aria-expanded={compare} onClick={() => setCompare(!compare)}>{compare ? copy.copies.hideCompare : copy.copies.compare}</Button>
            </span>
          </>
        )}
      </div>
      {compare && d && orig && <ComparePosts job={j} orig={orig} otherJob={jobs.find((x) => x.id === orig.id)} confidence={d.confidence} moved />}
      {editing && e && (
        <CardScores job={j} entry={e} line={line} onClose={closeEditor} inert={inert} ed={ed}
          send={(send, moves) => act(send, moves ? { text: copy.rejected.saveToast(name), undo: undoMove } : undefined)} />
      )}
    </article>
  );
}
