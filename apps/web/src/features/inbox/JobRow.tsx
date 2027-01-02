import { memo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { AfterActs } from '@/features/detail/afterMove';
import { toast } from '@/lib/messages';
import { BanIcon, BellIcon, InfoIcon, LinkIcon, Undo2Icon } from 'lucide-react';
import { copy, daysSince, endedWord, statusLabel, type ClosedEntry, type DuplicateEntry, type JobSummary, type RejectedEntry } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useDupAnswer, useMoveBack, useUndoDupAnswer, useUndoMoveBack } from '@/api/hooks';
import { ChatButton } from '@/features/chat/ChatButton';
import { tip } from '@/features/shell/KeyTip';
import { ActionMenu } from '@/features/detail/ActionMenu';
import { followItems, useFollowUp } from '@/features/detail/FollowUp';
import { fullWake } from '@/features/detail/snooze';
import { Badge, NewChip, WokeBadge } from '@/features/shared/MetaLine';
import { CopyMark, copyMark, lookState, oneOthers, paren } from '@/features/shared/DuplicateNote';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { dayLabel, dueLabel } from '@/lib/follow-up';
import { companyLabel, dayOrToday, jobAndTitle, jobInSentence, linkLabel, shortDate, siteName } from '@/lib/format';
import { inFollowUp, type ListId } from '@/lib/lists';
import { focusAfterUndo } from '@/lib/return-focus';
import { cn } from '@/lib/utils';

/** 36 px, 44 px in the phone layout (`useCompact`'s query, as CSS so 200 rows hold no listeners). In px: larger text must not grow them
 * until the row has no room for its words. */
export const ICON = 'size-[36px] p-0 max-[840px]:size-[44px] [@media(height<480px)]:size-[44px]';

/** What a row may ask of the list. One object for the life of the list, so a row draws again only when its own data changes. */
export interface RowActs {
  open: (id: number) => void;
  chat: (id: number) => void;
  /** A decision made on a row: what it does to the job beside the list. Nothing when that is another job. */
  decide: (id: number) => AfterActs | undefined;
  pass: (j: JobSummary) => void;
  followDialog: (id: number, focus: 'date' | 'reason') => void;
  /** Follow up's Select. */
  tick?: (id: number, on: boolean) => void;
  /** Asks to send a Filtered row's answer with its press (false while Keep all out is out, or just after a row went); `end` once it settles. */
  begin: (e: { detail: number; currentTarget: Element }) => boolean;
  end: () => void;
}

export interface JobRowProps {
  job: JobSummary;
  /** `stage` and `finished`: the Board's lists (a phone's stages, and Finished). */
  list: ListId | 'stage' | 'finished';
  acts: RowActs;
  /** `localDay()` of this render. */
  today: string;
  /** What the (i) says, when you did something with another job at the company. */
  been?: string;
  /** Filtered: why it is there, one of the three. */
  entry?: RejectedEntry;
  duplicate?: DuplicateEntry;
  closed?: ClosedEntry;
  /** Filtered holds nothing but closed posts. */
  onlyClosed?: boolean;
  /** Its closing is new to the person. */
  fresh?: boolean;
  /** Your score line now. */
  line: number;
  selected: boolean;
  /** An edit of its scores was not saved. */
  notSaved: boolean;
  noProfile: boolean;
  /** Select is on: its tick. A press anywhere on the row is the tick's, and nothing else on it is pressed. */
  ticked?: boolean;
}

/** Why the app put the job aside, short for its row and whole for the hover. */
function whyFiltered({ job: j, line, entry: e, duplicate: d, closed: c, onlyClosed }: JobRowProps): { short: string; full: string } {
  if (c) return { short: (onlyClosed ? copy.closedPost.alone : copy.closedPost.row)(c.reason), full: `${copy.closedPost.said(siteName(j.url), c.reason)} ${copy.rejected.movedOn(dayOrToday(c.at))}.` };
  const moved = e || d ? ` ${copy.rejected.movedOn(shortDate((e ?? d)!.at))}.` : '';
  if (d) {
    const { rows, open } = lookState(j);
    if (rows.length >= 2) {
      const short = open.length < rows.length ? copy.looks.left(open.length) : copy.looks.lookAlike(rows.length);
      return { short, full: `${short}.${moved}` };
    }
  }
  if (d && j.matchedBy === 'post') return { short: copy.copies.known, full: `${j.knownPostAt ? copy.copies.knownFound(shortDate(j.knownPostAt)) : ''}${moved}`.trim() };
  if (d) {
    const o = j.duplicateOf;
    const sure = j.matchVerdict ? undefined : j.matchConfidence; // the flagged look's own, never the move run's
    return { short: 'Looks like a job you already have', full: `${o ? `${copy.copies.sameAs(j.title !== null && j.title === o.title)} ${jobInSentence(o)} - ${o.title}${paren(o.history)}${sure === undefined ? '' : `, ${sure}% sure`}.` : ''}${moved}` };
  }
  if (!e) return { short: '', full: '' };
  const reason = copy.rejected.reason(e.score, e.below, e.refresh, e.below !== line);
  const r = e.rule;
  if (r) return { short: `Rule: ${r.text}`, full: `${reason} ${copy.rejected.ruleLead} ${r.text}${r.why ? copy.rejected.ruleWhy(r.why) : ''}${r.deleted ? copy.rejected.ruleDeleted : ''}${copy.rejected.capped}${r.id !== null ? ` ${copy.rejected.ruleBacked(r.support, r.movedBack, r.min)}` : ''}${moved}` };
  if (e.dealbreaker) return { short: `Your dealbreaker: ${e.dealbreaker}`, full: `${reason} ${copy.rejected.userDealbreaker(e.dealbreaker)}${moved}` };
  return { short: `Below your score line of ${e.below}`, full: `${reason}${moved}` };
}

export const pay = (j: JobSummary) => (j.salaryShort && j.salaryShort !== copy.notListed ? j.salaryShort : 'Pay not listed');
export const place = (j: JobSummary) => [...new Set([j.workMode, j.location === copy.notListed ? null : j.location].filter(Boolean))].join(', ') || copy.locationNotListed;

/** A waiting copy's one line, the first that applies: checking, not finished, another post, maybe, what is left, same title. */
function copyLine(j: JobSummary): string {
  const { rows, open } = lookState(j);
  if (!rows.length) return j.matchedBy === 'post' ? copy.copies.known : j.matchFailed ? copy.looks.notFinished : copy.looks.maybe;
  if (rows.every((l) => l.state === 'unchecked')) return copy.looks.notFinished;
  if (open.some((l) => l.state === 'known')) return copy.copies.known;
  if (open.some((l) => l.state === 'same')) return copy.looks.maybe;
  return open.length < rows.length ? copy.looks.left(open.length) : copy.looks.sameTitle;
}

/** The third line: the one thing to know about the job now, else its pay and place. `aside`: shown at its end. */
function third(p: JobRowProps): { body: ReactNode; full: string; aside?: ReactNode } {
  const { job: j, list, today, entry, duplicate, closed, notSaved, noProfile } = p;
  const plain = (full: string, tone?: string) => ({ body: <span className={tone}>{full}</span>, full });
  if (notSaved) return plain('Scores not saved', 'text-mid');
  // How it ended and when. A job with no ending of yours is one the app put aside.
  if (list === 'finished') return plain(`${j.sameCopy ? 'Same job as another' : endedWord(j.ended)} ${shortDate(j.statusChangedAt)}`);
  if (j.lookProgress) return plain(copy.looks.checkingCopies);
  if (j.error && !j.progress) {
    const failed = j.error.run === 'read' ? "Couldn't read the post" : copy.failed[j.error.run];
    return { body: <span className="text-mid">{failed}</span>, full: `${failed}. ${j.error.message}` };
  }
  if (j.progress) return plain(j.progress.waiting ?? `${j.progress.label}, step ${j.progress.at ?? j.progress.step} of ${j.progress.of ?? 4}`);
  const due = j.followUpOn && dueLabel(j.followUpOn, today);
  if (list === 'snoozed') {
    const at = j.snoozeUntil ? new Date(j.snoozeUntil) : null;
    const from = j.snoozedFrom ?? 'ingested';
    const where = from === 'ingested' ? 'To decide' : statusLabel(from);
    // The time too when it is today or tomorrow: the day alone does not say enough.
    const soon = !!at && at.getTime() - Date.now() < 48 * 3_600_000;
    const back = at ? `Back in ${where} ${soon ? fullWake(at) : dayLabel(at.toLocaleDateString('en-CA'), false)}` : 'Snoozed until you bring it back';
    const full = at ? `Snoozed until ${fullWake(at)}, then back in ${where}` : `${back}, was ${where}`;
    if (!due) return { body: back, full };
    const why = j.followUpReason ? `: ${j.followUpReason}` : '';
    return { body: <><span className="text-mid">{due}</span>{`${why}. ${back}`}</>, full: `${due}${why}. ${full}` };
  }
  // Filtered says why it is there: its follow-up is no concern of that list.
  if (due && list !== 'filtered') {
    const n = Math.max(0, daysSince(j.statusChangedAt));
    const tail = j.followUpReason ? `: ${j.followUpReason}` : j.status === 'applied' ? `, applied ${n === 0 ? 'today' : n === 1 ? '1 day ago' : `${n} days ago`}` : j.status === 'ingested' || j.status === 'initialized' ? ', not decided' : `, ${statusLabel(j.status)}`;
    return { body: <><span className="text-mid">{due}</span>{tail}</>, full: `${due}${tail}` };
  }
  const aged = (since: string, word: string) => {
    const n = daysSince(since);
    return n >= 3 ? <span className="shrink-0 tabular-nums"><span aria-hidden>{n}d</span><span className="sr-only">{`, ${word} ${n} days ago`}</span></span> : undefined;
  };
  if (list === 'filtered') {
    const why = whyFiltered(p);
    return { body: why.short, full: why.full, aside: aged((closed ?? entry ?? duplicate)?.at ?? j.statusChangedAt, 'filtered') };
  }
  if (j.stopped) return { ...plain(copyLine(j)), aside: aged(j.statusChangedAt, 'added') };
  // Why a copy is back, until it is first opened: then its pay and place again.
  if (list === 'decide' && j.backFrom !== undefined && j.isNew) return { body: copy.closedPost.backRow, full: copy.closedPost.back };
  const next = j.nextRound && (j.nextRound.scheduledAt ? `Interview ${shortDate(j.nextRound.scheduledAt)}` : `Next: ${j.nextRound.kind}`);
  const unscored = j.score == null && !j.matching ? (noProfile ? 'No score yet: set up your profile' : 'Not scored') : null;
  const facts = [unscored, pay(j), place(j)].filter(Boolean) as string[];
  // One run of text, so what is cut off stays inside the line; wide spaces set the facts apart.
  const gap = '\u2002\u00a0';
  return {
    body: <>{next && <b className="font-semibold">{next}</b>}{next && gap}{facts.join(gap)}</>,
    full: [next, ...facts].filter(Boolean).join(', '),
    aside: j.followUpOn
      ? <span className="flex shrink-0 items-center gap-1" title={`Follow up ${dayLabel(j.followUpOn)}${j.followUpReason ? `: ${j.followUpReason}` : ''}`}><BellIcon aria-hidden className="size-3.5" /><span className="sr-only">Follow up </span>{dayLabel(j.followUpOn, false)}</span>
      : aged(j.statusChangedAt, 'added'),
  };
}

/** The row's or Board card's one mark, the first that applies. */
export function mark({ job: j, list, fresh }: Pick<JobRowProps, 'job' | 'list' | 'fresh'>): ReactNode {
  const word = (text: string, tone = 'text-muted-foreground', title?: string) => <span className={cn('shrink-0 text-xs font-semibold', tone)} title={title}>{text}</span>;
  // Back from snooze says more than New does (the row stays pale blue while it is unopened).
  if (j.wokeAt) return <WokeBadge id={j.id} />;
  // New and "Moved back" belong to To decide: "Mark <n> new as seen" is there.
  if (fresh || ((list === 'decide' || list === 'stage') && j.isNew)) return <NewChip />;
  if (list === 'decide' && j.movedBack && j.status === 'ingested') return word(copy.rejected.movedBack(dayOrToday(j.statusChangedAt)));
  if (j.stale) return word('Old score', 'text-mid', 'Scored against an older profile');
  if (j.dealbreakerHit && list !== 'filtered') return <Badge className="flex-none bg-lo-soft text-lo">Dealbreaker</Badge>;
  if (j.researchSkipped) return word('Not researched', undefined, copy.researchSkipped(j.researchSkipped.reason));
  if (j.scoreYours) return word('Your score');
  if (j.ratedByYou > 0) return word(copy.yours.ratedOf5(j.ratedByYou));
  return null;
}

/** The score, or for a possible copy how sure the AI is that you have the job. */
function Chip({ job: j, duplicate, noProfile }: JobRowProps) {
  const box = 'h-6 w-10 rounded text-sm';
  // Research matched it, not the AI: no percentage. (With look-alikes, their own states say so.)
  const known = duplicate && j.matchedBy === 'post' && !lookState(j).rows.length;
  const m = known ? { known: true as const } : duplicate || j.stopped ? copyMark(j) ?? (duplicate ? { tip: copy.looks.tipStill } : null) : null;
  if (m) return <CopyMark mark={m} className={box} />;
  return <ScoreTile className={box} score={j.score} stale={j.stale} noProfile={noProfile && j.score == null} ingest={j.matching || (!!j.progress && !j.error && j.status === 'initialized')} error={!!j.error && !j.progress && j.status === 'initialized'} />;
}

function FollowBell({ job: j, acts }: { job: JobSummary; acts: RowActs }) {
  const follow = useFollowUp(j, true);
  return (
    <ActionMenu label={`Follow up with ${jobInSentence(j)}`} items={followItems(j, follow, (focus) => acts.followDialog(j.id, focus))}
      trigger={<Button variant="ghost" className={ICON} data-act="bell" aria-label={`Follow up with ${jobInSentence(j)}`} title={j.followUpOn ? `Follow up ${dayLabel(j.followUpOn)}${j.followUpReason ? `: ${j.followUpReason}` : ''}` : 'Follow up'}><BellIcon /></Button>} />
  );
}

/** Move to Inbox, or Different job for a copy the AI moved: each at once, with its Undo. */
function FilteredAction({ job: j, entry: e, duplicate: d, acts }: { job: JobSummary; entry?: Pick<RejectedEntry, 'eventId'>; duplicate?: DuplicateEntry; acts: RowActs }) {
  const back = useMoveBack(j.id);
  const undoBack = useUndoMoveBack();
  const answer = useDupAnswer(j.id);
  const undoAnswer = useUndoDupAnswer(j.id);
  const busy = useRef(false);
  const [out, setOut] = useState(false);
  const name = jobInSentence(j, true);
  // A moved copy with several look-alikes: one answer for all of them, the ids the bar sends.
  const { rows, open, all, quiet, others, saidSame } = lookState(j);
  const many = !e && rows.length >= 2;
  const can = open.filter((l) => l.canDifferent).length;
  if (many && (saidSame || !can)) return <span />;
  const press = (ev: MouseEvent) => {
    if (busy.current || !acts.begin(ev)) return;
    busy.current = true;
    setOut(true);
    const eventId = (e ?? d)!.eventId;
    const after = acts.decide(j.id);
    const named = many ? others : d && oneOthers(j);
    const ids = named ? { others: named } : {};
    const sent: Promise<unknown> = e ? back.mutateAsync({ eventId }) : answer.mutateAsync({ same: false, eventId, ...ids });
    const run = () => {
      const p: Promise<unknown> = sent.then((r) => (e ? undoBack.mutateAsync({ id: j.id, eventId: (r as { eventId?: number }).eventId }) : undoAnswer.mutateAsync({ eventId, ...(named && { others: (r as { others?: number[] } | undefined)?.others ?? named }) })));
      focusAfterUndo(`article[data-job-id="${j.id}"]`, p);
      const arrive = after?.reopen?.();
      if (arrive) void p.then(arrive, () => undefined);
      return p;
    };
    sent.then(
      () => { after?.go(); toast(many ? copy.looks.allToast(all, quiet.length, true) : copy.rejected.backToast(name), { undo: { said: copy.rejected.undoBack(name), failed: `Couldn't undo the answer on ${jobInSentence(j)}.`, run } }); },
      () => undefined,
    ).finally(() => { busy.current = false; setOut(false); acts.end(); });
  };
  const label = e ? 'Move to Inbox' : many ? copy.looks.allLabel(rows.length, can) : 'Different job';
  return <Button variant="ghost" className={ICON} disabled={out} aria-label={`${e ? label : `${label}, move to To decide`}: ${jobInSentence(j)}`} title={label} onClick={press}><Undo2Icon /></Button>;
}

/** One job in an Inbox list: score, company, title, one line and one mark, and its two icons in the same places on every row. */
export const JobRow = memo(function JobRow(p: JobRowProps) {
  const { job: j, list, acts, been, selected, ticked } = p;
  const picking = ticked !== undefined;
  const name = companyLabel(j);
  const title = j.title ?? (j.company ? '' : linkLabel(j.url));
  const line3 = third(p);
  return (
    <article
      data-job-id={j.id}
      tabIndex={picking ? undefined : 0}
      aria-current={selected || undefined}
      onClick={picking ? undefined : () => acts.open(j.id)}
      // preventDefault: the panel opens and focuses inside this keydown, and the Enter's keypress would click what it lands on.
      onKeyDown={picking ? undefined : (e) => { if (e.target === e.currentTarget && e.key === 'Enter') { e.preventDefault(); acts.open(j.id); } }}
      className={cn('relative flex cursor-pointer gap-3 border-b px-4 py-3 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset', ((list === 'decide' && j.isNew) || p.fresh) && 'bg-new-soft shadow-[inset_3px_0_0_var(--new)]', selected && 'bg-accent hover:bg-accent',
        // As tall as with its two icons: no row moves as Select comes and goes.
        picking && 'min-h-[93px] pl-12 [@media(min-width:841px)_and_(min-height:480px)]:min-h-[77px]')}
    >
      {picking && (
        // The label is the hit area.
        <label className="absolute inset-0 flex cursor-pointer items-center pl-4">
          <input type="checkbox" aria-label={`Select ${jobAndTitle(j)}`} className="size-5 scroll-my-28 accent-primary outline-offset-2 outline-ring focus-visible:outline-3" checked={ticked} onChange={(e) => acts.tick?.(j.id, e.target.checked)} />
        </label>
      )}
      <Chip {...p} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <span className="truncate font-semibold" title={name}>{name}</span>
            {been && <span className="shrink-0 text-new" title={been}><InfoIcon aria-hidden className="size-3.5" /><span className="sr-only">{been}</span></span>}
          </div>
          {mark(p)}
        </div>
        <div className="truncate" title={title}>{title}</div>
        <div className="flex items-center gap-2 text-muted-foreground">
          <span className="min-w-0 flex-1 truncate" data-line title={line3.full}>{line3.body}</span>
          {line3.aside}
        </div>
      </div>
      {/* The click stays off the row; React bubbles the portalled menu's clicks here too. */}
      {!picking && <div className="-my-3 -mr-2 flex shrink-0 cursor-default flex-col items-center justify-between py-0.5" onClick={(e) => e.stopPropagation()}>
        {list === 'decide' && (j.status === 'ingested' || (j.status === 'initialized' && j.error && !j.progress)) && !j.stopped ? (
          <Button variant="ghost" className={ICON} data-act="pass" data-key="p" aria-label={`Pass on ${jobInSentence(j)}`} onClick={() => acts.pass(j)} {...tip('Pass', 'Moves this job to Done.', 'P')}><BanIcon /></Button>
        ) : list === 'follow' || (list === 'stage' && inFollowUp(j, p.today)) ? <FollowBell job={j} acts={acts} />
          : list === 'filtered' && (p.closed || p.entry || p.duplicate) ? <FilteredAction job={j} entry={p.closed ?? p.entry} duplicate={p.duplicate} acts={acts} />
            : <span />}
        <ChatButton className={ICON} jobId={j.id} company={name} hasChat={j.hasChat} onChat={acts.chat} />
      </div>}
    </article>
  );
});
