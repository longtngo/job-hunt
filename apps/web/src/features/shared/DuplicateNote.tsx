import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { skipToken, useIsMutating, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckIcon, InfoIcon, LinkIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { copy, skillKey, type HistoryItem, type JobRef, type JobSummary, type LookView, normText } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { toast } from '@/lib/messages';
import { refused, tooSoon } from '@/lib/too-soon';
import { DECIDES, UNDOES, useApplyAgain, useApplyEnabled, useDupAnswer, useDupAuto, useNotDuplicate, useOkRejected, useRun, useSameCopy, useUndoDupAnswer, useUndoMove, useUndoNotDuplicate, useUndoOk } from '@/api/hooks';
import { isWeb, jobInSentence, shortDate, siteName } from '@/lib/format';
import { jobAndStanding } from '@/lib/folded';
import { useCompact, useMedia } from '@/lib/use-compact';
import { useInTime } from '@/lib/use-in-time';
import { cn } from '@/lib/utils';

/** A move to Done the still-open check made, with nothing said since of how it ended: the post's doing, never worded as yours. */
export const postClosed = (h: HistoryItem) => h.kind === 'done' && !!h.closed && !h.ended;

const ITEM: Record<HistoryItem['kind'], (h: HistoryItem) => string> = {
  applied: (h) => `You applied on ${shortDate(h.at)}`,
  done: (h) => (postClosed(h) ? copy.closedPost.history(shortDate(h.at)) : h.byPost ? `${copy.copies.movedPostHistory} on ${shortDate(h.at)}` : h.byAi ? `${copy.copies.movedHistory} on ${shortDate(h.at)}` : h.outcome === 'Abandoned' ? `You set it aside on ${shortDate(h.at)}` : `${h.outcome ?? 'Done'} on ${shortDate(h.at)}`),
  archived: (h) => `Archived on ${shortDate(h.at)}`,
  inbox: () => 'In your Inbox',
};
/** The other job's dated events, one line. */
export const historyLine = (h: HistoryItem[]) => h.map((x) => ITEM[x.kind](x)).join(' · ');
/** The dot colour of one history item, shared by the note and the sheet's history list: rejected red, applied green, in the Inbox amber, the rest muted. */
export const eventDot = (x: Pick<HistoryItem, 'kind' | 'outcome'>) => (x.outcome === 'Rejected' ? 'bg-lo' : x.kind === 'applied' ? 'bg-hi' : x.kind === 'inbox' ? 'bg-mid' : 'bg-muted-foreground');
/** The one dot for a whole history: that of the first item that is a rejection, else an application, else in the Inbox. */
const tone = (h: HistoryItem[]) => eventDot(h.find((x) => x.outcome === 'Rejected') ?? h.find((x) => x.kind === 'applied') ?? h.find((x) => x.kind === 'inbox') ?? { kind: 'archived' });

/** The other job's dated events as one line behind a tone dot (the card note, the sheet's history list). */
export const History = ({ h }: { h: HistoryItem[] }) => h.length > 0 ? <div className="mt-1 flex items-center gap-1.5 text-foreground"><i aria-hidden className={cn('size-2 shrink-0 rounded-full', tone(h))} /><span>{historyLine(h)}</span></div> : null;

/** The other job's name as a link; a span with role=button, not a <button>: a native button is atomic and would jump to its own line instead of wrapping inside the sentence. The note's box swallows the click, so it opens that job and never the row it sits in. */
export const OtherLink = ({ o, onOpen, text, after }: { o: JobRef; onOpen: (id: number) => void; text?: string; /** Part of the link, and so of its name. */ after?: ReactNode }) => {
  const open = () => onOpen(o.id);
  return (
    <span role="button" tabIndex={0} className="cursor-pointer font-semibold text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      onClick={open} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); open(); } }}>
      {text ?? `${jobInSentence(o)} - ${o.title}`}{after}
    </span>
  );
};

/** The grey box; it swallows clicks, so nothing in it opens the row it sits in. */
export const NoteBox = ({ children, info }: { children: ReactNode; info?: boolean; /** Read by the job view's note only. */ warn?: boolean }) => (
  <div className={cn('mt-2 rounded-md px-3 py-2 text-[12.5px] wrap-anywhere', info ? 'bg-new-soft text-foreground' : 'bg-muted text-muted-foreground')} onClick={(e) => e.stopPropagation()}>{children}</div>
);

/** The note on the job's own view: amber with a warning sign where an answer is needed, blue with an information sign otherwise. */
const ViewNote = ({ children, warn }: { children: ReactNode; warn?: boolean }) => {
  const Icon = warn ? TriangleAlertIcon : InfoIcon;
  return (
    <div data-testid="copy-note" data-tone={warn ? 'warn' : 'info'} className={cn('mt-3 flex gap-2 rounded-md px-3 py-2 text-sm wrap-anywhere text-foreground', warn ? 'bg-mid-soft' : 'bg-new-soft')}>
      <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', warn ? 'text-mid' : 'text-new')} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
};
/** Where the other job stands, in a few words for the parentheses after its name. */
const where = (o: JobRef) => (o.status === 'snoozed' ? 'snoozed' : earlier(o.history ?? []).replace(/^you applied/, 'applied'));
const stands = (o: JobRef) => (where(o) ? ` (${where(o)})` : '');
const fullName = (o: JobRef) => [o.title, where(o)].filter(Boolean).join(', ');

/** The item that names the other job's state: its rejection, else its application, else the Inbox, else its last event. */
const pick = (h: HistoryItem[]) => h.find((i) => i.outcome === 'Rejected') ?? h.find((i) => i.kind === 'applied') ?? h.find((i) => i.kind === 'inbox') ?? h.at(-1);
/** The other job's state in a few words for a sentence ("you applied Dec 4"): its rejection, else its application, else the Inbox, else its last event. */
const earlier = (h: HistoryItem[]): string => {
  const x = pick(h);
  if (!x) return '';
  const d = shortDate(x.at);
  if (x.kind === 'applied') return `you applied ${d}`;
  if (x.kind === 'inbox') return 'in your Inbox';
  if (x.kind === 'archived') return `archived ${d}`;
  if (postClosed(x)) return `its post closed ${d}`;
  return x.outcome === 'Rejected' ? `rejected you ${d}` : x.outcome === 'Abandoned' ? `you set it aside ${d}` : `${(x.outcome ?? 'done').toLowerCase()} ${d}`;
};
/** What you did with the other job, as the end of "Filtered out: ...". */
const didWith = (o: JobRef) => {
  if (o.status === 'snoozed') return 'you snoozed that job';
  const x = pick(o.history ?? []);
  if (!x) return '';
  if (x.kind === 'inbox') return 'you have that job in your Inbox';
  const d = shortDate(x.at);
  if (x.kind === 'applied') return `you applied to that job ${d}`;
  if (x.kind === 'archived') return `you archived that job ${d}`;
  if (postClosed(x)) return `that job's post closed ${d}`;
  if (x.outcome === 'Rejected') return `that job rejected you ${d}`;
  if (x.byAi) return `the app set that job aside ${d}`; // the app's move, never worded as yours
  return x.outcome === 'Abandoned' ? `you set that job aside ${d}` : `you marked that job ${(x.outcome ?? 'done').toLowerCase()} ${d}`;
};
/** `earlier` in parentheses after the other job's name, with its leading space; nothing when there is no state. */
export const paren = (h: HistoryItem[]) => (earlier(h) ? ` (${earlier(h)})` : '');
/** The other job's status for the comparison table, as the history line words it. */
const statusOf = (h: HistoryItem[]) => {
  const x = pick(h);
  return !x ? 'Not listed' : x.kind === 'applied' ? `Applied ${shortDate(x.at)}` : x.kind === 'inbox' ? 'In your Inbox' : x.outcome === 'Rejected' ? `Rejected ${shortDate(x.at)}` : ITEM[x.kind](x);
};

/** A summary's pay when it has one (`copy.notListed` is the absence). */
const listedPay = (x?: JobSummary): string | null => (x?.salaryShort && x.salaryShort !== copy.notListed ? x.salaryShort : null);

/** Where a job is done, in a few words: its work mode and place. */
const placeOf = (x?: Pick<JobSummary, 'workMode' | 'location'>) => [...new Set([x?.workMode, x?.location === copy.notListed ? null : x?.location].filter(Boolean))].join(', ') || 'Not listed';

const PHONE_44 = 'max-[840px]:h-11 [@media(height<480px)]:h-11';

/** What a card's one "Different job" names: what "Different from all" would, so every job compared is recorded. Undefined, never an empty
 * list, with no flag (the server takes the blocking job) or no look that takes a Different. */
export function oneOthers(j: JobSummary): number[] | undefined {
  const { others } = lookState(j);
  return j.duplicateOf && others.length ? others : undefined;
}

/** "Different job" on a copy that was waiting: it is scored, and the message takes that back. */
export function useDifferent() {
  const notDuplicate = useNotDuplicate();
  const undo = useUndoNotDuplicate();
  return (j: JobSummary) => {
    const other = j.duplicateOf?.id;
    const others = oneOthers(j);
    void notDuplicate.mutateAsync(others ? { id: j.id, others } : j.id).then(
      (r) => toast(`${jobInSentence(j, true)} is being scored.`, other == null ? {} : { undo: {
        said: `${jobInSentence(j, true)} is waiting for you again.`, failed: `Couldn't undo the answer on ${jobInSentence(j)}.`,
        run: () => undo.mutateAsync({ id: j.id, others: r?.others ?? others ?? [other] }),
      } }),
      () => undefined, // the MutationCache toasts the refusal
    );
  };
}

/** "Same" on a copy that was waiting (`other`: the look-alike named; none: the flagged one): the message takes it back. */
function useSame(j: JobSummary) {
  const same = useSameCopy();
  const undoMove = useUndoMove();
  const say = useSayAnswered();
  const run = (other?: number) => same.mutateAsync(other === undefined ? j.id : { id: j.id, other }).then(({ eventId, into }) => {
    const undo = () => undoMove.mutateAsync({ id: j.id, eventId });
    const of = other === undefined ? j.duplicateOf : j.looks?.find((l) => l.job.id === other)?.job;
    if (of) say(j.id, { of, undo });
    const to = into ?? of;
    toast(copy.copies.sameToast(to ? jobAndStanding(to) : 'a job you have'), { undo: { said: `${jobInSentence(j, true)} is as it was.`, failed: `Couldn't undo the answer on ${jobInSentence(j)}.`, run: undo } });
  });
  return { run, isPending: same.isPending };
}

/** What a waiting copy offers: Check again after a failed review, Same, Different; Re-apply only in the job's sheet (`detail`). The Board card and the sheet draw them in the note. */
function WaitingButtons({ job: j, detail, barred }: { job: JobSummary; detail?: boolean; /** Same and Different are in the action bar. */ barred?: boolean }) {
  const different = useDifferent();
  const same = useSame(j);
  const again = useApplyAgain();
  const run = useRun();
  const applyOn = useApplyEnabled();
  return (
    <>
      {j.matchFailed && <Button size="sm" variant={barred ? 'outline' : 'default'} disabled={run.isPending} onClick={() => run.mutate({ id: j.id, kind: 'match' })}>{copy.copies.checkAgain}</Button>}
      {j.duplicateOf && !barred && (
        <>
          <Button size="sm" variant={j.matchFailed ? 'outline' : 'default'} disabled={same.isPending}
            onClick={() => same.run().catch(() => undefined /* the MutationCache toasts the refusal */)}>{copy.copies.same}</Button>
          <Button size="sm" variant="outline" onClick={() => different(j)}>{copy.copies.different}</Button>
        </>
      )}
      {detail && applyOn && <ConfirmButton size="sm" className={cn(barred && PHONE_44)} disabled={again.isPending} label={copy.copies.applyAnyway} onConfirm={() => again.mutate({ id: j.id, on: true })} />}
    </>
  );
}

/** A look the server still asks about (`settle`): the same title, the same job by the AI or research, or the flagged one with no verdict. */
const asked = (j: JobSummary, l: LookView) => l.exact || l.via === 'post' || l.verdict === 'same' || (l.verdict === null && l.job.id === j.duplicateOf?.id);
/** The rows of a card: those, and any with no verdict (its check is running or failed). */
const listedLooks = (j: JobSummary) => (j.looks ?? []).filter((l) => asked(j, l) || l.verdict === null);

/** What a row may say of its look, read positively: anything unrecognised is not checked, never the same. */
const rowState = (l: LookView, running: boolean) => {
  if (l.via === 'post') return 'known';
  if (l.via !== 'ai' && l.via !== 'title') return 'unchecked';
  if (l.verdict === 'same' || l.verdict === 'different' || l.verdict === 'unsure') return l.verdict;
  return l.verdict === null && running ? 'pending' : 'unchecked';
};

/** Answered on the other job with no button left here. The held flag keeps its Different, so it stays one to answer. */
const settledThere = (l: LookView) => l.answeredThere && !l.canDifferent && !l.canSame;

/** The one reading of a card's look-alikes, for the card, the action bar and the Inbox row: the rows, those still open, whether one was
 * answered Same (the server asks nothing more then), the others checked and not listed (judged different, or not sure), which "Different from all" records too, and the
 * ids that answer sends. */
export function lookState(j: JobSummary) {
  const listed = listedLooks(j);
  const rows = listed.map((l) => ({ ...l, state: rowState(l, !!j.lookProgress) }));
  const open = rows.filter((l) => !l.dismissed && !l.same && !settledThere(l));
  const quiet = (j.looks ?? []).filter((l) => !l.dismissed && l.canDifferent && (l.verdict === 'different' || l.verdict === 'unsure') && !listed.includes(l));
  // `all`: how many listed looks a Different has named once the open ones are answered (a closed or flagging look never is).
  const all = rows.filter((l) => l.dismissed || l.canDifferent).length;
  return { rows, open, all, saidSame: rows.some((l) => l.same), quiet, others: [...open, ...quiet].filter((l) => l.canDifferent).map((l) => l.job.id) };
}

/** What a possible copy shows in place of a score. From its look-alikes: the strongest open one the AI calls the same, else "?" with what is
 * known of the open ones. Without looks: the flag's own number. Null: nothing to say. */
export function copyMark(j: JobSummary): { known: true } | { sure: number } | { tip: string } | null {
  const { rows, open } = lookState(j);
  const failed = { tip: 'Copy check failed' };
  if (!rows.length) {
    if (j.matchFailed) return failed;
    const sure = j.matchVerdict ? undefined : j.matchConfidence;
    return sure !== undefined ? { sure } : j.matchVerdict ? { tip: j.matchVerdict === 'unsure' ? copy.looks.aiUnsure : copy.looks.tipStill } : null;
  }
  if (rows.every((l) => l.state === 'unchecked')) return failed;
  if (open.some((l) => l.state === 'known')) return { known: true };
  const sure = open.flatMap((l) => (l.state === 'same' && l.confidence !== undefined ? [l.confidence] : []));
  if (sure.length) return { sure: Math.max(...sure) };
  const l = open.find((x) => x.state === 'unsure') ?? open.find((x) => x.state === 'different');
  return { tip: l?.state === 'unsure' ? copy.looks.aiUnsure : l?.confidence !== undefined ? copy.looks.tipDifferent(l.confidence) : copy.looks.tipStill };
}

export function CopyMark({ mark: m, className }: { mark: NonNullable<ReturnType<typeof copyMark>>; className: string }) {
  if ('sure' in m) return <span data-testid="score" title={copy.looks.tipSure(m.sure)} className={cn(className, 'grid place-items-center bg-mid-soft font-semibold text-mid tabular-nums')}>{m.sure}%<span className="sr-only"> sure it is a job you have</span></span>;
  // The tooltip is on the drawn mark, which screen readers skip: they get its words once.
  const [tip, drawn, tone] = 'known' in m ? [copy.copies.known, <LinkIcon key="l" className="size-3.5" />, 'bg-muted text-muted-foreground'] : [m.tip, '?', 'bg-mid-soft font-semibold text-mid'];
  return (
    <span data-testid="score" className={cn(className, 'grid', tone)}>
      <span aria-hidden title={tip} className="grid place-items-center">{drawn}</span><span className="sr-only">{tip}</span>
    </span>
  );
}

/** The job view's status line after Same (`of`) or Different from all (`all`), with its Undo. */
type Answered = { undo: () => Promise<unknown>; until: number; of?: JobRef; all?: number; moved?: boolean };
const answeredKey = (id: number) => ['answered', id];
// ponytail: mirrors the server's UNDO_WINDOW; a waiting copy's answer comes back with no `undoUntil`.
const UNDO_FOR = 10 * 60_000;
export function useSayAnswered() {
  const qc = useQueryClient();
  return (id: number, a: Omit<Answered, 'until'>) => void qc.setQueryData(answeredKey(id), { ...a, until: Date.now() + UNDO_FOR });
}

/** Lasts until the job is left (this view goes), and only while the job still stands as the answer left it. */
export function useAnsweredLine(j: JobSummary, onOpen: (id: number) => void): ReactNode {
  const qc = useQueryClient();
  const busy = useAnswering();
  const { data: a } = useQuery<Answered | null>({ queryKey: answeredKey(j.id), queryFn: skipToken });
  useEffect(() => () => qc.removeQueries({ queryKey: answeredKey(j.id) }), [qc, j.id]);
  const inTime = useInTime(a?.until ?? 0);
  // A moved copy is Done before and after its Same: the look says whether that still stands.
  const holds = !!a && (!a.of ? j.status !== 'done' && !j.stopped : a.moved ? !!j.looks?.some((l) => l.same && l.job.id === a.of!.id) : j.status === 'done');
  if (!a || !holds) return null;
  const undo = () => void a.undo().then(
    () => qc.setQueryData(answeredKey(j.id), null),
    (e: Error) => toast.error(`Couldn't undo the answer on ${jobInSentence(j)}. ${e.message}`), // the Undo hooks are silent
  );
  return (
    <p data-answered className="mt-2 wrap-anywhere text-muted-foreground">
      {a.of ? <>{copy.looks.finishedAs} <OtherLink o={a.of} onOpen={onOpen} text={a.of.title} />{stands(a.of)}</> : copy.looks.allStatus(a.all ?? 0, !!a.moved)}
      {inTime && <> · <Button variant="link" size="sm" className={cn('h-auto p-0 underline', PHONE_44)} disabled={busy} onClick={undo}>{copy.looks.undo}</Button></>}
    </p>
  );
}

/** Several to answer, while the post can still be answered; one keeps the one-job card. The card and Compare both go by this. */
export const severalLooks = (j: JobSummary) => listedLooks(j).length >= 2 && !!(j.moved || j.stopped || (j.status === 'initialized' && j.lookProgress && !j.applyAgain));

type Row = ReturnType<typeof lookState>['rows'][number];
const verdictText = (l: Row) => (l.state === 'same' ? copy.looks.aiSame(l.confidence) : l.state === 'different' ? copy.looks.aiDifferent(l.confidence) : l.state === 'unsure' ? copy.looks.aiUnsure : l.state === 'pending' ? copy.looks.checkingRow : copy.looks.notChecked);
const whyText = (l: Row) => (l.state === 'pending' ? copy.looks.answerOnce : l.state === 'unchecked' ? copy.looks.compareYourself : l.state === 'known' ? undefined : l.reason);

/** A known post's line: the same link seen before, dated when that is known. */
const KnownLine = ({ look: l, found }: { look: Row; found: (date: string) => string }) => (
  <span className="inline-flex items-center gap-1"><LinkIcon aria-hidden className="size-4 shrink-0" />{!l.foundAt ? copy.copies.known : (l.dismissed ? copy.looks.knownAnswered : found)(shortDate(l.foundAt))}</span>
);

type CardProps = { job: JobSummary; onOpen: (id: number) => void; detail?: boolean; barred?: boolean; /** The look-alikes Compare's table shows, and its toggle. */ shown?: number[]; onPick?: (id: number) => void };

/** An answer or an Undo is still out, from whichever surface sent it (a card, Compare, the bar, a message): nothing else is answered meanwhile. */
export function useAnswering() {
  return useIsMutating({ mutationKey: DECIDES }) + useIsMutating({ mutationKey: UNDOES }) > 0;
}

/** Each look-alike's own answer, its Undo, and where focus goes after: the card's rows and Compare's columns answer alike. */
function useLookAnswers(j: JobSummary, focus: (next?: number, undone?: true) => void) {
  const notDuplicate = useNotDuplicate();
  const undoNot = useUndoNotDuplicate();
  const same = useSame(j);
  const ok = useOkRejected();
  const undoOk = useUndoOk();
  const answer = useDupAnswer(j.id);
  const undoAnswer = useUndoDupAnswer(j.id);
  const redrawn = useRef(new Map<number, number>()); // row -> when its own answer redrew its buttons
  const sent = useRef(false);
  const moved = j.moved;
  const act = !j.archived;
  const busy = useAnswering();
  const say = useSayAnswered();
  const name = jobInSentence(j, true);
  const undoFailed = `Couldn't undo the answer on ${jobInSentence(j)}.`;
  const state = lookState(j);
  const { rows, open, saidSame } = state;
  // An answer's Undo goes when the server stops taking it: no button that can only fail.
  const until = rows.map((l) => l.undoUntil).filter((u) => !!u && Date.parse(u) > Date.now()).sort()[0]; // the next to go (ISO sorts by time)
  useInTime(until ? Date.parse(until) : 0);
  const late = (l: Row) => !!l.undoUntil && Date.now() >= Date.parse(l.undoUntil);

  // An answer that ends the card takes the focused button with it: focus goes to the job's title, never the body.
  useLayoutEffect(() => () => {
    if (sent.current) queueMicrotask(() => { if (document.activeElement === document.body) document.querySelector<HTMLElement>('[data-job-title]')?.focus({ focusVisible: true } as FocusOptions); });
  }, []);
  // A refusal is the MutationCache's to say; the other rows stay as they are.
  // `next` null: the redraw places focus (an Undo, below).
  const after = (row: number, p: Promise<unknown>, next?: number | null) => {
    sent.current = true;
    void p.then(() => { redrawn.current.set(row, Date.now()); if (next !== null) focus(next); }, () => undefined);
  };
  // An Undo puts its row's buttons back: focus goes to the first of them once they are drawn.
  const back = useRef<number | null>(null);
  const asks = rows.map((l) => `${l.job.id}:${!!(l.dismissed || l.same)}`).join();
  useLayoutEffect(() => {
    const id = back.current;
    if (id === null || !rows.some((l) => l.job.id === id && !l.dismissed && !l.same)) return;
    back.current = null;
    focus(id, true);
  }, [asks]); // eslint-disable-line react-hooks/exhaustive-deps -- a redraw of the rows' answers is the only news
  const press = (row: number, fn: () => void) => (e: React.MouseEvent) => {
    if (tooSoon(e, redrawn.current.get(row) ?? -Infinity)) refused(e.currentTarget);
    else fn();
  };

  const sayDifferent = (id: number) => {
    const at = rows.findIndex((l) => l.job.id === id);
    const next = [...rows.slice(at + 1), ...rows.slice(0, at)].find((l) => open.includes(l) && l.state !== 'pending');
    const last = !open.some((l) => l.job.id !== id && asked(j, l) && l.canDifferent); // a closed or flagging look is asked no more
    const said = moved ? answer.mutateAsync({ same: false, eventId: moved.eventId, others: [id] }) : notDuplicate.mutateAsync({ id: j.id, others: [id] });
    after(id, said.then(() => {
      // the last one: the card goes, so the message holds the Undo
      if (!last) return;
      const run = () => (moved ? undoAnswer.mutateAsync({ eventId: moved.eventId, others: [id] }) : undoNot.mutateAsync({ id: j.id, others: [id] }));
      const all = rows.filter((l) => l.dismissed).length + 1; // those answered before, and this one
      say(j.id, { all, moved: !!moved, undo: run });
      toast(copy.looks.allToast(all, 0, !!moved), { undo: { said: moved ? copy.rejected.undoBack(name) : `${name} is waiting for you again.`, failed: undoFailed, run } });
    }), next?.job.id);
  };
  const saySame = (id: number) => {
    if (!moved) return after(id, same.run(id));
    const items = [{ jobId: j.id, eventId: moved.eventId }];
    after(id, ok.mutateAsync({ items: [{ ...items[0], same: true, other: id }] }).then(() => {
      const run = () => undoOk.mutateAsync({ items });
      const of = rows.find((l) => l.job.id === id)?.job;
      if (of) say(j.id, { of, moved: true, undo: run });
      toast(copy.rejected.okToast(name), { undo: { said: copy.rejected.undoBack(name), failed: undoFailed, run } });
    }));
  };
  const undo = (id: number, wasSame?: true) => {
    if (!moved) return undoNot.mutateAsync({ id: j.id, others: [id] });
    return wasSame ? undoOk.mutateAsync({ items: [{ jobId: j.id, eventId: moved.eventId }] }) : undoAnswer.mutateAsync({ eventId: moved.eventId, others: [id] });
  };
  const undoRow = (id: number, wasSame?: true) => {
    back.current = id;
    after(id, undo(id, wasSame).catch((e: Error) => { back.current = null; toast.error(`${undoFailed} ${e.message}`); throw e; }), null); // the Undo hooks are silent
  };

  const answers = (l: Row) => {
    const o = l.job;
    const full = fullName(o);
    return l.dismissed || l.same ? <>
      <b>{copy.looks.youSaid(!!l.same)}</b>
      {act && !late(l) && <Button size="sm" variant="ghost" className={PHONE_44} disabled={busy} aria-label={copy.looks.undoOn(full)} onClick={press(o.id, () => undoRow(o.id, l.same))}>{copy.looks.undo}</Button>}
    </> : saidSame ? <span className="text-muted-foreground">{copy.looks.notAnswered}</span> : act && (!l.canSame && !l.canDifferent
      ? <span className="text-muted-foreground">{o.history.some(postClosed) ? copy.looks.closedRow : copy.looks.notAsked}</span> : <>
      {l.canSame && <Button size="sm" variant="outline" className={PHONE_44} disabled={busy || l.state === 'pending'} aria-label={copy.looks.sameAs(full)} onClick={press(o.id, () => saySame(o.id))}>{copy.copies.same}</Button>}
      {l.canDifferent && <Button size="sm" variant="outline" className={PHONE_44} disabled={busy || l.state === 'pending'} aria-label={copy.looks.differentFrom(full)} onClick={press(o.id, () => sayDifferent(o.id))}>{copy.copies.different}</Button>}
    </>);
  };
  return { ...state, asks, answers, answer, undoAnswer, name, undoFailed };
}

/** How many look-alikes Compare's table has room for beside "This post". */
function useMaxLooks() {
  const wide = useMedia('(min-width: 1366px)');
  return !useCompact() && wide ? 3 : 2;
}

/** Which of a post's several look-alikes Compare's table shows: the first ones until picked (on a phone two, the second peeking). The card's toggles go by the same list. */
export function useLooksInTable(j: JobSummary) {
  const max = useMaxLooks();
  const [picked, setPicked] = useState<number[] | null>(null);
  const ids = severalLooks(j) ? lookState(j).rows.map((l) => l.job.id) : [];
  const kept = picked?.filter((id) => ids.includes(id));
  return { shown: (kept?.length ? kept : ids.slice(0, max)).slice(-max), setShown: setPicked, pick: (shown: number[], id: number) => setPicked(toggleShown(shown, id, max)) };
}

/** The table's look-alikes after one is picked: in it, it leaves (never the last one); else it joins, and the oldest gives way. */
const toggleShown = (shown: number[], id: number, max: number) => (!shown.includes(id) ? [...shown, id].slice(-max) : shown.length > 1 ? shown.filter((x) => x !== id) : shown);

/** Where the table's box stops hiding a column: the right edge of the pinned "This post", else the box's left edge. */
const clearOf = (pin: Element, box: Element) => (getComputedStyle(pin).position === 'sticky' ? pin.getBoundingClientRect().right : box.getBoundingClientRect().left);

/** Scrolls the table sideways so this job's column stands beside the pinned "This post". */
export function showColumn(root: HTMLElement | null, id: number) {
  const th = root?.querySelector<HTMLElement>(`th[data-th="${id}"]`);
  const pin = th?.parentElement?.children[1];
  const box = th?.closest('[data-scroll]');
  if (th && pin && box) box.scrollLeft += th.getBoundingClientRect().left - clearOf(pin, box);
}

// Focus in the table comes wholly into view, out from under the pinned columns where there are any: the browser leaves a cell that is
// partly in view where it is. Keyboard only: the table must not move under a press.
const reveal = (e: FocusEvent<HTMLDivElement>) => {
  const cell = e.target.closest('td, th');
  const pin = cell?.parentElement?.children[1];
  if (!cell || !pin || !e.target.matches(':focus-visible') || getComputedStyle(cell).position === 'sticky') return;
  const box = e.currentTarget.getBoundingClientRect();
  const hidden = cell.getBoundingClientRect().left - clearOf(pin, e.currentTarget);
  if (hidden < 0 || cell.getBoundingClientRect().right > box.right + 1) e.currentTarget.scrollLeft += hidden;
};

/** A look-alike's state in the few words a chip has room for. */
const shortState = (o: JobRef) => where(o).replace(/^you set it aside/, 'set aside');
const chipName = (o: JobRef) => [o.title, shortState(o)].filter(Boolean).join(' · ');

const CELL = 'border-b px-1.5 py-2 text-left align-top';
const CHIP = 'inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-md border border-primary bg-accent px-2.5 font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-[840px]:min-h-11';

type CompareProps = {
  job: JobSummary;
  /** The earlier job, compared alone where the post has no several look-alikes. */
  orig?: JobRef | null;
  /** A listed job's summary, when the list has it: pay, place and skills. */
  others: (id: number) => JobSummary | undefined;
  /** The look-alikes in the table, where the post has several. */
  shown?: number[];
  onShown?: (ids: number[]) => void;
  onOpen?: (id: number) => void;
  /** Absent where the check gave none or did not finish. */
  confidence?: number;
  moved: boolean;
  /** A link folded into `orig` (backlog 289): the columns are the link and your job. */
  link?: boolean;
};

/** This post beside the earlier job, or beside two or three of its look-alikes, each with its reason and its own answer. */
export function ComparePosts({ job: j, orig, others, shown = [], onShown, onOpen = () => undefined, confidence, moved, link }: CompareProps) {
  const compact = useCompact();
  const max = useMaxLooks();
  const root = useRef<HTMLDivElement>(null);
  const [choice, setChoice] = useState('');
  // What a pick pushed out, here or on the card, is said until the next change of the table.
  const [before, setBefore] = useState<{ shown: number[]; out?: number }>({ shown });
  if (before.shown.join() !== shown.join()) {
    setBefore({ shown, out: shown.some((id) => !before.shown.includes(id)) ? before.shown.find((id) => !shown.includes(id)) : undefined });
    setChoice('');
  }
  const { answers, rows, saidSame, asks } = useLookAnswers(j, () => undefined);
  // An answer keeps focus in its column, on the first button of what it redraws to.
  const pressed = useRef<{ id: number; asks: string }>(null);
  useLayoutEffect(() => {
    const p = pressed.current;
    if (!p || p.asks === asks) return;
    pressed.current = null;
    const b = root.current?.querySelector<HTMLElement>(`td[data-col="${p.id}"] button`);
    b?.focus({ focusVisible: true } as FocusOptions);
    b?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [asks]);
  const many = severalLooks(j);
  const cols = many
    ? shown.flatMap((id) => rows.filter((l) => l.job.id === id)).map((l) => ({ o: l.job, look: l as (typeof rows)[number] | undefined }))
    : orig ? [{ o: orig, look: rows.find((l) => l.job.id === orig.id) }] : [];
  if (!cols.length) return null;
  const one = cols.length === 1;
  const known = !many && j.matchedBy === 'post';
  const board = (url: string | null | undefined) => (url ? siteName(url) : 'Not listed');
  const pay = (x: JobSummary) => listedPay(x) ?? 'Not listed';
  // A look-alike the list does not have has no pay or place to compare: a dash, marked neither way. The job compared alone reads "Not listed".
  const listed = (o: JobRef, read: (x?: JobSummary) => string) => { const x = others(o.id); return x || !many ? read(x) : null; };
  const lines: [string, string, (o: JobRef) => string | null][] = [
    ['Company', j.company ?? 'Not listed', (o) => o.company ?? 'Not listed'],
    ['Title', j.title ?? 'Not listed', (o) => o.title ?? 'Not listed'],
    ['Site', board(j.url), (o) => board(o.url)],
    ['Pay', pay(j), (o) => listed(o, (x) => (x ? pay(x) : 'Not listed'))],
    ['Place', placeOf(j), (o) => listed(o, placeOf)],
  ];
  const same = (a: string, b: string) => normText(a) === normText(b);
  const mine = new Map((j.techs ?? []).map((t) => [skillKey(t), t]));
  const skills = (names: string[], marked: boolean) => (
    <ul className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[0.8125rem]">
      {names.map((t) => (marked && mine.has(skillKey(t))
        ? <li key={t} className="inline-flex items-center gap-0.5"><CheckIcon aria-hidden className="size-3 shrink-0 text-primary" /><span className="min-w-0">{t}</span><span className="sr-only">{copy.looks.matches}</span></li>
        : <li key={t} className="text-muted-foreground">{t}</li>))}
    </ul>
  );

  // Phone: the table scrolls inside its own box, two posts wide, with the row names and "This post" pinned. Not in a box under 18rem (large
  // text on a phone): the two would take most of it and hide the column in focus.
  const pin = (i: 0 | 1) => (compact ? cn('bg-inherit @min-[18rem]:sticky @min-[18rem]:z-10', i ? 'left-19.5 border-r' : 'left-0') : '');
  // A column with answers is never narrower than its "Different" button (6rem); past that the box scrolls sideways.
  const share = compact && !one ? `calc(4.875rem + (100% - 4.875rem) * ${(cols.length + 1) * 46 / 100})` : undefined;
  const floor = many ? `calc(${compact ? 4.875 : 5.25}rem + ${(cols.length + 1) * 6}rem)` : share && '100%';
  const head = (title: string, state: string | undefined, url: string, which: string, col?: number) => (
    <th key={col ?? 'this'} scope="col" data-th={col} className={cn(CELL, 'font-semibold', col === undefined && pin(1))}>
      {many && !one && col !== undefined && (
        <Button size="icon-sm" variant="ghost" className="float-right max-[840px]:size-11" aria-label={copy.looks.removeCol(which)} onClick={() => remove(col)}><XIcon aria-hidden /></Button>
      )}
      {title}
      {state && <span className="block font-normal text-muted-foreground">{state}</span>}
      {isWeb(url) && <a href={url} target="_blank" rel="noopener noreferrer" className="flex min-h-9 w-fit items-center font-normal text-primary underline max-[840px]:min-h-11">Open post<span className="sr-only"> ({which})</span></a>}
    </th>
  );

  const names = cols.map((c) => c.o);
  const rest = many ? rows.filter((l) => !shown.includes(l.job.id)).map((l) => l.job) : [];
  const full = cols.length >= max;
  const gone = rows.find((l) => l.job.id === before.out && !shown.includes(l.job.id))?.job;
  // A change from the chips or the picker redraws the control in hand: the next one, else the picker, else the heading, takes focus.
  const show = (ids: number[], to: string, column?: number) => {
    flushSync(() => onShown?.(ids));
    (root.current?.querySelector<HTMLElement>(to) ?? root.current?.querySelector<HTMLElement>('[data-compare]'))?.focus();
    if (column !== undefined) showColumn(root.current, column);
  };
  const remove = (id: number) => show(toggleShown(shown, id, max), '[data-chip]:not([aria-disabled]), select');
  const swap = () => { if (choice) show(toggleShown(shown, Number(choice), max), 'select', Number(choice)); };

  return (
    <div ref={root} className={cn('col-span-full min-w-0 text-sm', !compact && cols.length > 1 && 'ml-[50%] w-[min(67.5rem,calc(100cqw-2.5rem))] -translate-x-1/2')} onClick={(e) => e.stopPropagation()}>
      <h3 data-compare tabIndex={-1} className="scroll-mt-16 rounded-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50">{copy.looks.heading(one)}</h3>
      {many && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span role="status" className="text-muted-foreground">{copy.looks.inTable(cols.length, Math.min(max, rows.length))}{gone && copy.looks.replaced(shortState(gone) || gone.title)}</span>
          {names.map((o) => (
            <button key={o.id} type="button" data-chip aria-disabled={one || undefined} className={CHIP} aria-label={(one ? copy.looks.chipOnly : copy.looks.chipRemove)(chipName(o))} onClick={() => { if (!one) remove(o.id); }}>
              <span className="max-w-[20ch] truncate">{o.title}</span>{shortState(o) && <span>· {shortState(o)}</span>}{!one && <XIcon aria-hidden className="size-4 shrink-0" />}
            </button>
          ))}
          {rest.length > 0 && (
            <span className="flex max-w-full items-center gap-1.5">
              <select aria-label={copy.looks.addJob} value={choice} className="h-9 max-w-full min-w-0 rounded-lg border border-input bg-background px-2 max-[840px]:h-11"
                onChange={(e) => setChoice(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); swap(); } }}>
                <option value="">{full ? copy.looks.swapInto : copy.looks.addTo}</option>
                {rest.map((o) => <option key={o.id} value={o.id}>{chipName(o)}{full && copy.looks.replaces(shortState(names[0]) || names[0].title)}</option>)}
              </select>
              <Button size="sm" variant="outline" className={PHONE_44} disabled={!choice} onClick={swap}>{full ? copy.looks.swap : copy.looks.add}</Button>
            </span>
          )}
        </div>
      )}
      <div className="@container mt-2">
      {/* The padding is the pinned columns' width (the names, then 46% of the rest), so what takes focus scrolls clear of them. */}
      <div data-scroll className={cn('relative overflow-x-auto', compact && !one && '@min-[18rem]:scroll-pl-[calc(4.875rem+(100%-4.875rem)*0.46)]')} onFocus={reveal}>
        <table className="w-full table-fixed border-separate border-spacing-0 wrap-anywhere" style={{ width: share, minWidth: floor }}>
          <colgroup><col className={compact ? 'w-19.5' : 'w-21'} />{[0, ...names].map((_, i) => <col key={i} />)}</colgroup>
          <thead><tr className="bg-card">
            <td className={cn('border-b', pin(0))} />
            {link ? head(copy.folded.thisLink, undefined, j.url, 'this link') : head('This post', saidSame ? copy.looks.finishedCopy : `New, ${moved ? 'filtered out' : 'waiting for you'}`, j.url, 'this post')}
            {names.map((o) => (many ? head(statusOf(o.history), undefined, o.url, chipName(o), o.id) : link ? head(copy.folded.yourJob, undefined, o.url, 'your job', o.id) : head('The job you have', statusOf(o.history), o.url, 'the job you have', o.id)))}
          </tr></thead>
          <tbody>
            {lines.map(([label, a, read]) => {
              const cells = names.map((o) => { const b = read(o); return { o, b, differs: b !== null && !same(a, b) }; });
              const differs = cells.some((c) => c.differs);
              const allSame = cells.every((c) => c.b !== null && !c.differs);
              return (
                <tr key={label} className={one && differs ? 'bg-mid-soft' : 'bg-card'}>
                  <th scope="row" className={cn(CELL, 'font-normal', pin(0))}>{label}{(allSame || (one && differs)) && <span className={cn('block', allSame ? 'text-muted-foreground' : 'text-mid')}>{allSame ? 'Same' : 'Different'}</span>}</th>
                  <td className={cn(CELL, pin(1))}>{a}</td>
                  {cells.map(({ o, b, differs: d }) => (
                    <td key={o.id} className={cn(CELL, !one && d && 'bg-mid-soft')}>
                      {b === null ? '—' : many && label === 'Title' ? <OtherLink o={o} onOpen={onOpen} text={b} /> : b}
                      {!one && d && <span className="block text-xs text-mid">{copy.looks.different}</span>}
                    </td>
                  ))}
                </tr>
              );
            })}
            {cols.some((c) => c.look) && (
              <tr className="bg-card">
                <th scope="row" className={cn(CELL, 'font-normal', pin(0))}>Skills</th>
                <td className={cn(CELL, pin(1))}>{mine.size ? <><div className="mb-1 font-semibold">{copy.looks.skillsOwn(cols.find((c) => c.look)!.look!.skills.total)}</div>{skills([...mine.values()], false)}</> : '—'}</td>
                {cols.map(({ o, look }) => {
                  const theirs = others(o.id)?.techs;
                  return (
                    <td key={o.id} className={CELL}>
                      {!!look?.skills.total && <div className="mb-1 font-semibold">{copy.looks.skillsOf(look.skills.shared, look.skills.total)}</div>}
                      {theirs?.length ? skills([...new Map(theirs.map((t) => [skillKey(t), t])).values()], true) : '—'}
                    </td>
                  );
                })}
              </tr>
            )}
            {many && <>
              <tr className="bg-card">
                <th scope="row" className={cn(CELL, 'font-normal', pin(0))}>{copy.looks.why}</th>
                <td className={cn(CELL, pin(1))} />
                {cols.map(({ o, look: l }) => l && (
                  <td key={o.id} className={CELL}>
                    {l.state === 'known'
                      ? <KnownLine look={l} found={copy.looks.researchFound} />
                      : <><div>{verdictText(l)}</div><div className="text-[0.8125rem] text-muted-foreground">{whyText(l)}</div></>}
                  </td>
                ))}
              </tr>
              <tr className="bg-card">
                <th scope="row" className={cn(CELL, 'font-normal', pin(0))}>{copy.looks.yourAnswer}</th>
                <td className={cn(CELL, pin(1))} />
                {cols.map(({ o, look: l }) => l && (
                  <td key={o.id} data-col={o.id} role="group" aria-label={copy.looks.answerFor(fullName(o))} className={CELL}
                    onClickCapture={(e) => { if ((e.target as Element).closest('button')) pressed.current = { id: o.id, asks }; }}>
                    <div className="mb-1.5 text-muted-foreground">{chipName(o)}</div>
                    <div className={cn('flex flex-wrap items-center gap-3', compact && '[&>button]:basis-full')}>{answers(l)}</div>
                  </td>
                ))}
              </tr>
            </>}
          </tbody>
        </table>
      </div>
      </div>
      {known && j.knownPostAt && <p className="mt-5 text-base">{copy.copies.knownFound(shortDate(j.knownPostAt))}</p>}
      {!many && !known && j.matchReason && !j.matchFailed && <><h3 className="mt-5 font-semibold">Why the AI thinks so{confidence !== undefined && `, ${confidence}% sure`}</h3><p className="mt-1 max-w-[66ch] text-base wrap-anywhere">{j.matchReason}</p></>}
      {!many && !moved && <p className="mt-4 text-muted-foreground">{copy.copies.sameOrDifferent}</p>}
    </div>
  );
}

/** Several look-alikes on one card: each answered on its own row. "Different from all" is the action bar's. */
function LookList({ job: j, onOpen, detail, barred, shown = [], onPick }: CardProps) {
  const again = useApplyAgain();
  const run = useRun();
  const applyOn = useApplyEnabled();
  const root = useRef<HTMLDivElement>(null);
  const moved = j.moved;
  const act = !j.archived;
  // `undone`: that row's first button, else its title.
  const focus = (id?: number, undone?: true) => {
    const li = `li[data-id="${id}"]`;
    const el = id === undefined ? root.current?.querySelector<HTMLElement>('[data-home]') : (undone && root.current?.querySelector<HTMLElement>(`${li} button`)) || root.current?.querySelector<HTMLElement>(`${li} [role="button"]`);
    el?.focus({ focusVisible: true } as FocusOptions);
    el?.scrollIntoView?.({ block: 'nearest' });
    // A title taller than the pane does not move for `nearest`: its first line would stay under the header.
    const pane = el?.closest('[data-job-scroll]');
    if (el && pane && el.getBoundingClientRect().top < pane.getBoundingClientRect().top) el.scrollIntoView?.({ block: 'start' });
  };
  const { rows, open, saidSame, quiet, answers, answer, undoAnswer, name, undoFailed } = useLookAnswers(j, focus);
  const failed = rows.filter((l) => l.state === 'unchecked' && !settledThere(l)).length;
  const settling = !!j.lookProgress || failed > 0;
  const can = open.filter((l) => l.canDifferent).length;
  const notAlike = quiet.filter((l) => l.verdict === 'different').length; // "not sure" is recorded too, but never called not alike
  const matches = open.filter((l) => l.state === 'same' || l.state === 'known').length;
  const answered = rows.length - open.length;
  const flag = j.duplicateOf;
  const sure = j.matchVerdict ? undefined : j.matchConfidence; // the flagged look's own, and only of a "same"

  const link = (o: JobRef) => <OtherLink o={o} onOpen={onOpen} text={o.company === j.company ? o.title : undefined} />;
  const next = open[0]?.job;
  const Box = barred ? ViewNote : NoteBox;
  return (
    <div ref={root}>
      <Box {...(moved ? { info: true } : { warn: true })}>
        <div role="heading" aria-level={3} tabIndex={-1} data-home className="rounded-sm font-semibold text-foreground outline-none focus:ring-3 focus:ring-ring/50">
          {!moved ? (settling ? copy.looks.toCompare(rows.length, answered ? open.length : undefined) : copy.looks.toAnswer(open.length, matches, open.some((l) => l.state === 'known')))
            : answered ? <>
              <div>{copy.looks.answeredOf(answered, rows.length)}</div>
              {next && !saidSame && <><div>{copy.looks.stillToAnswer}</div><div>{link(next)}{stands(next)}</div></>}
            </> : <>
              <div>{copy.looks.looksLike}</div>
              {flag && <><div>{link(flag)}{stands(flag)}</div><div>{copy.looks.andMore(rows.length - 1)}</div></>}
              {sure !== undefined && <div>{copy.looks.filteredSure(sure)}</div>}
            </>}
        </div>
        {!saidSame && <div>{moved ? copy.looks.sameKeeps : copy.looks.sameMoves}</div>}
        {j.lookCapped && <div>{copy.looks.capped}</div>}
        {!saidSame && !j.lookProgress && notAlike > 0 && <div>{copy.looks.notAlike(notAlike)}{can > 0 && <><br />{copy.looks.recordsToo(copy.looks.allLabel(rows.length, can))}</>}</div>}
        {saidSame ? null : j.lookProgress ? <div role="status">{copy.looks.checking(j.lookProgress.of, j.lookProgress.done)}</div> : failed > 0 && (
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <p role="alert">{failed === rows.length ? copy.looks.failedAll(failed) : copy.looks.failedSome(failed, rows.length)} {copy.looks.waitsHere}{failed === rows.length && ` ${copy.looks.lookOver}`}</p>
            {/* A moved copy's looks are its move run's, which a new check never changes: it is answered instead. */}
            {act && !moved && <Button size="sm" variant={failed === rows.length ? 'default' : 'outline'} className={PHONE_44} disabled={run.isPending} onClick={() => run.mutate({ id: j.id, kind: 'match' })}>{copy.copies.checkAgain}</Button>}
          </div>
        )}
        {act && detail && applyOn && <div className="mt-1.5 text-foreground"><ConfirmButton size="sm" className={PHONE_44} disabled={again.isPending || answer.isPending} label={copy.copies.applyAnyway}
          onConfirm={() => (moved ? answer.mutateAsync({ same: true, eventId: moved.eventId }).then(
            () => toast(copy.rejected.sameAnywayToast(name), { undo: { said: copy.rejected.undoBack(name), failed: undoFailed, run: () => undoAnswer.mutateAsync({ eventId: moved.eventId }) } }),
            () => undefined,
          ) : again.mutate({ id: j.id, on: true }))} /></div>}
      </Box>
      <ul className="mt-2 divide-y text-sm wrap-anywhere" onClick={(e) => e.stopPropagation()}>
        {rows.map((l) => {
          const o = l.job;
          const full = fullName(o);
          const pick = !shown.includes(o.id) ? copy.looks.compare : shown.length > 1 ? copy.looks.removeFromTable : copy.looks.showInTable;
          const why = whyText(l);
          return (
            <li key={o.id} data-id={o.id} className="py-2">
              <div><OtherLink o={o} onOpen={onOpen} text={o.company === j.company ? o.title : undefined} after={where(o) && <small className="font-normal text-muted-foreground"> {where(o)}</small>} /></div>
              <div className="flex flex-wrap gap-x-3">
                {l.state === 'known'
                  ? <KnownLine look={l} found={copy.looks.knownRow} />
                  : <span>{verdictText(l)}</span>}
                {l.skills.total > 0 && <span className="text-muted-foreground">{copy.looks.skills(l.skills.shared, l.skills.total)}</span>}
              </div>
              {why && <p className="text-muted-foreground">{why}</p>}
              <div className="mt-1.5 flex flex-wrap items-center gap-3">
                {answers(l)}
                {onPick && <Button size="sm" variant="ghost" className={PHONE_44} aria-label={`${pick}: ${full}`} onClick={() => onPick(o.id)}>{pick}</Button>}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The one-job card's answered state, as a list row draws it: "You said Same" and its Undo, which stays after the message is gone. */
function SaidSame({ job }: { job: JobSummary }) {
  const { rows, answers } = useLookAnswers(job, () => undefined);
  const said = rows.find((l) => l.same);
  return said ? <div className="mt-1.5 flex flex-wrap items-center gap-3 text-foreground" onClick={(e) => e.stopPropagation()}>{answers(said)}</div> : null;
}

// The grey box on the card and in the sheet, for a flagged copy, a copy the AI moved to Done, a job blocked by an applied copy, or a failed AI check.
export function DuplicateNote(props: CardProps & { /** On the job's view, whose action bar holds Same job and Different job. */ barred?: boolean }) {
  const { job: j, onOpen, detail, barred } = props;
  const notDuplicate = useNotDuplicate();
  const again = useApplyAgain();
  const run = useRun();
  const applyOn = useApplyEnabled(); // off: no Re-apply; the history line, Different and the Undo of a choice stay
  const answer = useDupAnswer(j.id);
  const undoAnswer = useUndoDupAnswer(j.id);
  // The AI's move of this copy, while it is still the job's newest event (answered with OK or not): the summary says so.
  const moved = j.moved;
  const min = useDupAuto(); // the cached profile, no fetch of its own; until it loads the "Below your N%" sentence is left out
  const other = j.duplicateOf ?? j.blockedBy ?? null;
  const act = !j.archived; // the server refuses every answer on an archived job ("Restore the job first"): its note stays, its buttons go
  const Box = barred ? ViewNote : NoteBox;
  const overridden = <div className="mt-1 text-hi">{copy.copies.overridden} {!j.archived && <Button variant="link" size="sm" className="h-auto p-0 underline max-sm:min-h-0!" disabled={again.isPending} onClick={() => again.mutate({ id: j.id, on: false })}>Undo</Button>}</div>;
  const sure = j.matchVerdict ? undefined : j.matchConfidence; // never the move's own number: the flagged look's, and only of a "same"
  // With no flag the job carried on: how many look-alikes went unchecked. A row stored before looks has none to count.
  const counted = (j.looks ?? []).filter((l) => !l.dismissed && !l.answeredThere);
  const unread = j.duplicateOf ? 0 : counted.filter((l) => l.via !== 'post' && l.verdict === null).length;
  const failed = j.matchFailed && (j.lookProgress ? <div role="status">{copy.looks.checking(j.lookProgress.of, j.lookProgress.done)}</div> : (
    <>
      <b>{!unread ? copy.copies.failedBold : unread === counted.length ? copy.looks.uncheckedAll(unread) : copy.looks.uncheckedSome(unread, counted.length)}</b> {applyOn ? copy.copies.failedRest : copy.copies.failedRestOff}
      <div className="mt-1.5 text-foreground"><Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate({ id: j.id, kind: 'match' })}>{copy.copies.checkAgain}</Button></div>
    </>
  ));
  if (severalLooks(j)) return <LookList {...props} />;
  if (!other) {
    // Apply anyway with no job named: the server keeps naming none, so the choice and its Undo show, and a failed check still says so.
    if (j.applyAgain) return <Box warn={j.matchFailed}>{overridden}{failed}</Box>;
    // Blocked by a job whose read is unreadable: nothing to name, so no Same or Different, but Apply anyway still works.
    if (j.copyBlock) return (
      <Box>
        <span className="text-lo">{applyOn ? copy.copies.off : copy.copies.offQuiet}</span>
        {act && applyOn && <div className="mt-1.5 text-foreground"><ConfirmButton size="sm" className={cn(barred && PHONE_44)} disabled={again.isPending} label={copy.copies.applyAnyway} onConfirm={() => again.mutate({ id: j.id, on: true })} /></div>}
      </Box>
    );
    return failed ? <Box warn>{failed}</Box> : null;
  }
  const history = other.history ?? []; // an older API sends a ref without it (pinned by Inbox.spec)
  // The same two answers and toasts as the Duplicates card: the move's event is named, so the Undo never erases a later answer.
  const answerWith = (same: boolean, text: string) => {
    if (!moved) return;
    const others = same ? undefined : oneOthers(j);
    answer.mutateAsync({ same, eventId: moved.eventId, ...(others && { others }) }).then(
      (r) => toast(text, { undo: { said: copy.rejected.undoBack(name), failed: `Couldn't undo the answer on ${jobInSentence(j)}.`, run: () => undoAnswer.mutateAsync({ eventId: moved.eventId, ...(others && { others: r?.others ?? others }) }) } }),
      () => undefined, // the MutationCache toasts the server's message
    );
  };
  const name = jobInSentence(j, true);
  // On the job's view the other job reads by its title alone where the company is the same.
  const link = <OtherLink o={other} onOpen={onOpen} text={other.company === j.company ? other.title : undefined} />;
  // Research found this post for a job you have (backlog 85): no AI wording, and never its raw reason.
  const known = j.matchedBy === 'post';
  const knownFirst = <div>{copy.copies.knownLead} <OtherLink o={other} onOpen={onOpen} text={other.title} />{other.company && ` at ${other.company}`}.</div>;
  // A copy the AI moved to Done: the same two answers as the Duplicates card. After a Same or an OK the server takes no Different until it is
  // undone, so the card offers that Undo in its place.
  const saidSame = lookState(j).saidSame;
  if (moved && j.duplicateOf && barred) return (
    <ViewNote>
      {known ? (
        <>{knownFirst}<div>{didWith(other) ? `Filtered out: ${didWith(other)}.` : 'Filtered out.'}</div></>
      ) : (
        <>
          <div>Looks like the same job as {link}{stands(other)}. {sure !== undefined ? `The AI is ${sure}% sure, so it was filtered out.` : 'It was filtered out.'}</div>
          {history.length > 1 && <History h={history} />}
        </>
      )}
      {saidSame && <SaidSame job={j} />}
      {act && detail && applyOn && <div className="mt-1.5"><ConfirmButton size="sm" className={PHONE_44} disabled={answer.isPending} label={copy.copies.applyAnyway} onConfirm={() => answerWith(true, known ? `${name} moved back to your Inbox.` : copy.rejected.sameAnywayToast(name))} /></div>}
    </ViewNote>
  );
  if (moved && j.duplicateOf) return (
    <NoteBox>
      <div><b className="text-foreground">{copy.copies.movedByAi(sure)}.</b> {copy.copies.sameAs(false)} <OtherLink o={other} onOpen={onOpen} />{paren(history)}.</div>
      <History h={history} />
      {saidSame && <SaidSame job={j} />}
      {act && <div className="mt-1.5 flex flex-wrap gap-1.5 text-foreground">
        {!barred && !saidSame && <Button size="sm" variant="outline" disabled={answer.isPending} onClick={() => answerWith(false, copy.rejected.backToast(name))}>{copy.copies.different}</Button>}
        {detail && applyOn && <ConfirmButton size="sm" className={cn(barred && PHONE_44)} disabled={answer.isPending} label={copy.copies.applyAnyway} onConfirm={() => answerWith(true, copy.rejected.sameAnywayToast(name))} />}
      </div>}
    </NoteBox>
  );
  // Waiting on you: the AI's review failed, or it was not sure enough to move the copy.
  if (j.stopped && j.duplicateOf && (j.matchFailed || j.matchConfidence !== undefined || j.matchVerdict)) {
    const unsure = !j.matchFailed;
    const c = j.matchConfidence;
    const below = !j.matchVerdict && c !== undefined && !!min?.enabled && c < min.min; // only a same verdict can fall below your line
    const lead = j.matchVerdict === 'different' ? copy.copies.thinksDifferent : j.matchVerdict === 'unsure' || below ? copy.copies.notSure : copy.copies.looksSame;
    const actions = act && <div className="mt-1.5 flex flex-wrap gap-1.5 text-foreground" onClick={(e) => e.stopPropagation()}><WaitingButtons job={j} detail={detail} barred={barred} /></div>;
    if (barred && known && c !== undefined && !j.matchFailed) return (
      <ViewNote warn>
        {knownFirst}
        <div>Research matched it, {c}% sure.</div>
        {actions}
      </ViewNote>
    );
    if (barred) return (
      <ViewNote warn>
        <div>
          {j.matchFailed ? <>The check for copies did not finish. This may be the same job as {link}{stands(other)}. It waits here. Look it over before you apply.</> : (
            <>{lead} {link}{stands(other)}.{c !== undefined ? ` The AI is ${c}% sure${below ? `, below your ${min!.min}%` : ''}, so it waits for you.` : ' It waits for you.'}</>
          )}
        </div>
        {/* With no confidence there is no comparison under the tabs to carry the reason. */}
        {unsure && !known && j.matchReason && c === undefined && <div className="mt-1">{j.matchReason}</div>}
        {history.length > 1 && <History h={history} />}
        {actions}
      </ViewNote>
    );
    return (
      <>
        <div className={cn('mt-2 rounded-md bg-mid-soft px-2.5 py-1.5 text-[12.5px] wrap-anywhere', unsure ? 'text-mid' : 'text-foreground')} onClick={(e) => e.stopPropagation()}>
          {unsure ? (
            <>
              <div>{lead} <OtherLink o={other} onOpen={onOpen} />{paren(history)}{c !== undefined && `, ${c}% sure`}.{below && ` ${copy.copies.belowYours(min!.min)}`}</div>
              {!known && j.matchReason && <div className="mt-1">{j.matchReason}</div>}
            </>
          ) : (
            <>
              <b className="text-lo">{copy.copies.failedThisCopy}</b> {copy.copies.failedThisCopyRest}
              <div className="mt-1 text-foreground">Possibly the same as <OtherLink o={other} onOpen={onOpen} />{paren(history)}</div>
            </>
          )}
        </div>
        {unsure && <div className="mt-1 text-[12.5px]"><History h={history} /></div>}
        {actions}
      </>
    );
  }
  const ai = !!j.duplicateOf && j.matchedBy === 'ai';
  const flagLook = j.duplicateOf && j.looks?.find((l) => l.job.id === j.duplicateOf!.id); // none from an older API: Different stays
  return (
    <Box warn={j.matchFailed}>
      <div>{known ? copy.copies.knownLead : ai ? copy.copies.aiLead : copy.copies.lead} <OtherLink o={other} onOpen={onOpen} />.{ai && ` ${copy.copies.aiTail}`}</div>
      <History h={history} />
      {j.applyAgain ? (
        overridden
      ) : (
        <>
          {j.copyBlock ? <div className="mt-1 text-lo">{applyOn ? copy.copies.off : copy.copies.offQuiet}</div> : j.stopped && <div className="mt-1">{copy.copies.scoresIt}</div>}
          {act && (
            <div className="mt-1.5 flex flex-wrap gap-1.5 text-foreground">
              {j.stopped && j.duplicateOf ? <WaitingButtons job={j} detail={detail} barred={barred} /> : (!flagLook || flagLook.canDifferent) && <Button size="sm" variant="outline" disabled={notDuplicate.isPending} onClick={() => { const others = oneOthers(j); notDuplicate.mutate(others ? { id: j.id, others } : j.id); }}>{copy.copies.different}</Button>}
              {j.copyBlock && applyOn && !(j.stopped && j.duplicateOf) && <ConfirmButton size="sm" className={cn(barred && PHONE_44)} disabled={again.isPending} label={copy.copies.applyAnyway} onConfirm={() => again.mutate({ id: j.id, on: true })} />}
            </div>
          )}
        </>
      )}
    </Box>
  );
}
