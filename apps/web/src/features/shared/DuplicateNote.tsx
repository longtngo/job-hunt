import { useState, type ReactNode } from 'react';
import { InfoIcon, TriangleAlertIcon } from 'lucide-react';
import { copy, type HistoryItem, type JobRef, type JobSummary } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { toast } from '@/lib/messages';
import { useApplyAgain, useApplyEnabled, useDupAnswer, useDupAuto, useNotDuplicate, useRun, useSameCopy, useUndoDupAnswer, useUndoMove, useUndoNotDuplicate } from '@/api/hooks';
import { isWeb, jobInSentence, shortDate, siteName } from '@/lib/format';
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
export const OtherLink = ({ o, onOpen, text }: { o: JobRef; onOpen: (id: number) => void; text?: string }) => {
  const open = () => onOpen(o.id);
  return (
    <span role="button" tabIndex={0} className="cursor-pointer font-semibold text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      onClick={open} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); open(); } }}>
      {text ?? `${jobInSentence(o)} - ${o.title}`}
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
const stands = (o: JobRef) => {
  const x = o.status === 'snoozed' ? 'snoozed' : earlier(o.history ?? []).replace(/^you applied/, 'applied');
  return x ? ` (${x})` : '';
};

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

/** Compare the two posts: this one and the earlier job side by side, each line marked Same or Different in words, then the AI's reason.
 * `other` is the earlier job's summary when the list has it. */
export function ComparePosts({ job: j, orig: o, otherJob, confidence, moved }: { job: JobSummary; orig: JobRef; otherJob?: JobSummary; /** Absent where the check gave none or did not finish. */ confidence?: number; moved: boolean }) {
  const known = j.matchedBy === 'post';
  const board = (url: string | null | undefined) => (url ? siteName(url) : 'Not listed');
  const pay = (x?: JobSummary) => listedPay(x) ?? 'Not listed';
  const rows: [string, string, string][] = [
    ['Company', j.company ?? 'Not listed', o.company ?? 'Not listed'],
    ['Title', j.title ?? 'Not listed', o.title],
    ['Site', board(j.url), board(o.url)],
    ['Pay', pay(j), pay(otherJob)],
    ['Place', placeOf(j), placeOf(otherJob)],
  ];
  const same = (a: string, b: string) => { const n = (x: string) => x.trim().replace(/\s+/g, ' ').toLowerCase(); return n(a) === n(b); };
  const head = (title: string, state: string, url: string, which: string) => (
    <th scope="col" className="border-b px-1.5 py-2 text-left align-top font-semibold">
      {title}
      <span className="block font-normal text-muted-foreground">{state}</span>
      {isWeb(url) && <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center font-normal text-primary underline max-[839px]:min-h-11">Open post<span className="sr-only"> ({which})</span></a>}
    </th>
  );
  return (
    <div className="col-span-full min-w-0 text-sm" onClick={(e) => e.stopPropagation()}>
      <h3 className="font-semibold">Compare the two posts</h3>
      <table className="mt-2 w-full table-fixed border-collapse wrap-anywhere">
        <thead><tr><td className="w-21 border-b" />{head('This post', `New, ${moved ? 'filtered out' : 'waiting for you'}`, j.url, 'this post')}{head('The job you have', statusOf(o.history), o.url, 'the job you have')}</tr></thead>
        <tbody>
          {rows.map(([label, a, b]) => (
            <tr key={label} className={cn(!same(a, b) && 'bg-mid-soft')}>
              <th scope="row" className="border-b px-1.5 py-2 text-left align-top font-normal">{label}<span className={cn('block', same(a, b) ? 'text-muted-foreground' : 'text-mid')}>{same(a, b) ? 'Same' : 'Different'}</span></th>
              <td className="border-b px-1.5 py-2 align-top">{a}</td>
              <td className="border-b px-1.5 py-2 align-top">{b}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {known && j.knownPostAt && <p className="mt-5 text-base">{copy.copies.knownFound(shortDate(j.knownPostAt))}</p>}
      {!known && j.matchReason && !j.matchFailed && <><h3 className="mt-5 font-semibold">Why the AI thinks so{confidence !== undefined && `, ${confidence}% sure`}</h3><p className="mt-1 max-w-[66ch] text-base wrap-anywhere">{j.matchReason}</p></>}
      {!moved && <p className="mt-4 text-muted-foreground">Same job moves this post to Finished. Different job has it scored.</p>}
    </div>
  );
}

const PHONE_44 = 'max-[839px]:h-11 [@media(height<480px)]:h-11';

/** "Different job" on a copy that was waiting: it is scored, and the message takes that back. */
export function useDifferent() {
  const notDuplicate = useNotDuplicate();
  const undo = useUndoNotDuplicate();
  return (j: Pick<JobSummary, 'id' | 'company' | 'companySource' | 'via' | 'url' | 'title' | 'duplicateOf'>) => {
    const other = j.duplicateOf?.id;
    void notDuplicate.mutateAsync(j.id).then(
      () => toast(`${jobInSentence(j, true)} is being scored.`, other == null ? {} : { undo: {
        said: `${jobInSentence(j, true)} is waiting for you again.`, failed: `Couldn't undo the answer on ${jobInSentence(j)}.`,
        run: () => undo.mutateAsync({ id: j.id, other }),
      } }),
      () => undefined, // the MutationCache toasts the refusal
    );
  };
}

/** What a waiting copy offers: Check again after a failed review, Same, Different; Apply anyway? only in the job's sheet (`detail`). The Board card and the sheet draw them in the note. */
function WaitingButtons({ job: j, detail, barred }: { job: JobSummary; detail?: boolean; /** Same and Different are in the action bar. */ barred?: boolean }) {
  const different = useDifferent();
  const same = useSameCopy();
  const undoMove = useUndoMove();
  const again = useApplyAgain();
  const run = useRun();
  const applyOn = useApplyEnabled();
  return (
    <>
      {j.matchFailed && <Button size="sm" variant={barred ? 'outline' : 'default'} disabled={run.isPending} onClick={() => run.mutate({ id: j.id, kind: 'match' })}>{copy.copies.checkAgain}</Button>}
      {j.duplicateOf && !barred && (
        <>
          <Button size="sm" variant={j.matchFailed ? 'outline' : 'default'} disabled={same.isPending}
            onClick={() => same.mutateAsync(j.id).then(({ eventId }) => toast(copy.copies.sameToast(jobInSentence(j, true)), { undo: { said: `${jobInSentence(j, true)} is as it was.`, failed: `Couldn't undo the answer on ${jobInSentence(j)}.`, run: () => undoMove.mutateAsync({ id: j.id, eventId }) } }), () => undefined /* the MutationCache toasts the refusal */)}>{copy.copies.same}</Button>
          <Button size="sm" variant="outline" onClick={() => different(j)}>{copy.copies.different}</Button>
        </>
      )}
      {detail && applyOn && <ConfirmButton size="sm" className={cn(barred && PHONE_44)} disabled={again.isPending} label={copy.copies.applyAnyway} onConfirm={() => again.mutate({ id: j.id, on: true })} />}
    </>
  );
}

// The grey box on the card and in the sheet, for a flagged copy, a copy the AI moved to Done, a job blocked by an applied copy, or a failed AI check.
export function DuplicateNote({ job: j, onOpen, detail, barred }: { job: JobSummary; onOpen: (id: number) => void; detail?: boolean; /** On the job's view, whose action bar holds Same job and Different job. */ barred?: boolean }) {
  const notDuplicate = useNotDuplicate();
  const again = useApplyAgain();
  const run = useRun();
  const applyOn = useApplyEnabled(); // off: no Apply anyway?; the history line, Different and the Undo of a choice stay
  const answer = useDupAnswer(j.id);
  const undoAnswer = useUndoDupAnswer(j.id);
  // The AI's move of this copy, while it is still the job's newest event (answered with OK or not): the summary says so.
  const moved = j.moved;
  const min = useDupAuto(); // the cached profile, no fetch of its own; until it loads the "Below your N%" sentence is left out
  const other = j.duplicateOf ?? j.blockedBy ?? null;
  const act = !j.archived; // the server refuses every answer on an archived job ("Restore the job first"): its note stays, its buttons go
  const Box = barred ? ViewNote : NoteBox;
  const overridden = <div className="mt-1 text-hi">{copy.copies.overridden} {!j.archived && <Button variant="link" size="sm" className="h-auto p-0 underline max-sm:min-h-0!" disabled={again.isPending} onClick={() => again.mutate({ id: j.id, on: false })}>Undo</Button>}</div>;
  const failed = j.matchFailed && (
    <>
      <b>{copy.copies.failedBold}</b> {applyOn ? copy.copies.failedRest : copy.copies.failedRestOff}
      <div className="mt-1.5 text-foreground"><Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate({ id: j.id, kind: 'match' })}>{copy.copies.checkAgain}</Button></div>
    </>
  );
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
    answer.mutateAsync({ same, eventId: moved.eventId }).then(
      () => toast(text, { undo: { said: copy.rejected.undoBack(name), failed: `Couldn't undo the answer on ${jobInSentence(j)}.`, run: () => undoAnswer.mutateAsync({ eventId: moved.eventId }) } }),
      () => undefined, // the MutationCache toasts the server's message
    );
  };
  const name = jobInSentence(j, true);
  // On the job's view the other job reads by its title alone where the company is the same.
  const link = <OtherLink o={other} onOpen={onOpen} text={other.company === j.company ? other.title : undefined} />;
  // Research found this post for a job you have (backlog 85): no AI wording, and never its raw reason.
  const known = j.matchedBy === 'post';
  const knownFirst = <div>{copy.copies.knownLead} <OtherLink o={other} onOpen={onOpen} text={other.title} />{other.company && ` at ${other.company}`}.</div>;
  // A copy the AI moved to Done (also after OK, the one way back): the same two answers as the Duplicates card.
  if (moved && j.duplicateOf && barred) return (
    <ViewNote>
      {known ? (
        <>{knownFirst}<div>{didWith(other) ? `Filtered out: ${didWith(other)}.` : 'Filtered out.'}</div></>
      ) : (
        <>
          <div>Looks like the same job as {link}{stands(other)}. The AI is {moved.confidence}% sure, so it was filtered out.</div>
          {history.length > 1 && <History h={history} />}
        </>
      )}
      {act && detail && applyOn && <div className="mt-1.5"><ConfirmButton size="sm" className={PHONE_44} disabled={answer.isPending} label={copy.copies.applyAnyway} onConfirm={() => answerWith(true, known ? `${name} moved back to your Inbox.` : copy.rejected.sameAnywayToast(name))} /></div>}
    </ViewNote>
  );
  if (moved && j.duplicateOf) return (
    <NoteBox>
      <div><b className="text-foreground">{copy.copies.movedByAi(moved.confidence)}.</b> {copy.copies.sameAs(false)} <OtherLink o={other} onOpen={onOpen} />{paren(history)}.</div>
      <History h={history} />
      {act && <div className="mt-1.5 flex flex-wrap gap-1.5 text-foreground">
        {!barred && <Button size="sm" variant="outline" disabled={answer.isPending} onClick={() => answerWith(false, copy.rejected.backToast(name))}>{copy.copies.different}</Button>}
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
              {j.stopped && j.duplicateOf ? <WaitingButtons job={j} detail={detail} barred={barred} /> : <Button size="sm" variant="outline" disabled={notDuplicate.isPending} onClick={() => notDuplicate.mutate(j.id)}>{copy.copies.different}</Button>}
              {j.copyBlock && applyOn && !(j.stopped && j.duplicateOf) && <ConfirmButton size="sm" className={cn(barred && PHONE_44)} disabled={again.isPending} label={copy.copies.applyAnyway} onConfirm={() => again.mutate({ id: j.id, on: true })} />}
            </div>
          )}
        </>
      )}
    </Box>
  );
}
