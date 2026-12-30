import { ChatOn } from '@/features/chat/live';
import { useLayoutEffect, useRef, type ReactNode, useContext } from 'react';
import { AlarmClockIcon, BanIcon, BellIcon, ChevronDownIcon, ExternalLinkIcon, MessageCircleIcon, MoreHorizontal, Trash2Icon, Undo2Icon } from 'lucide-react';
import { canMove, isSystemStatus, SNOOZABLE, STATUSES, statusLabel, type Ended, type JobDetail, copy, type ClosedEntry, type DuplicateEntry, type RejectedEntry, type Status } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { dayLabel } from '@/lib/follow-up';
import { lookState, useAnswering } from '@/features/shared/DuplicateNote';
import { jobInSentence } from '@/lib/format';
import { placeOf } from '@/lib/lists';
import { Kbd } from '@/features/shell/Shortcuts';
import { cn } from '@/lib/utils';
import { ActionMenu, type Item } from './ActionMenu';
import { followItems, type useFollowUp } from './FollowUp';
import { openPostOf, useRemoved } from './other-posts';
import { SnoozeMenu, SnoozeSplit, type TriggerProps } from './SnoozeMenu';
import { snoozeChoices, type SnoozeKey, type TimedKey } from './snooze';

export interface Lists { rejected: readonly RejectedEntry[]; duplicates?: readonly DuplicateEntry[]; closed?: readonly ClosedEntry[]; /** Your score line. */ line?: number }
/** Which set of buttons the bar draws. `none`: a job still being read or that could not be read, whose own box holds its ways out; the bar has only the post. */
export type BarPlace = 'none' | 'copy' | 'decide' | 'applying' | 'follow' | 'stage' | 'snoozed' | 'filtered' | 'finished';

export function barPlace(d: JobDetail, lists: Lists, today: string): BarPlace {
  if (d.status === 'initialized' && (d.error || d.progress)) return 'none';
  // A copy that waits for an answer, or one the AI moved: the same two answers.
  if (d.duplicateOf && (d.moved || d.stopped)) return 'copy';
  const p = placeOf(d, { today, ...lists });
  switch (p) {
    case 'applying': case 'follow': case 'snoozed': case 'finished': case 'decide': return p;
    case 'filtered': return 'filtered';
    case 'unread': return 'none';
    default: return 'stage';
  }
}

type Press = { detail: number; currentTarget: Element };

/** Everything the bar and the menu can do; the job's view owns the writes. */
export interface Acts {
  pass: () => void; applied: () => void; applyForMe: () => void; openRun: () => void;
  move: (to: Status) => void; finish: (ended: Ended) => void;
  snooze: (key: SnoozeKey) => void; specify: (from: 'main' | 'chevron' | 'change') => void;
  keepOut: () => void; same: () => void;
  /** With the press: refused on a job that has only just taken the answered one's place. */
  moveIn: (e: Press) => void; different: (e: Press) => void; differentAll: (e: Press) => void;
  followDialog: (focus: 'date' | 'reason') => void;
  ask: () => void; archive: () => void; read: () => void; research: () => void; score: () => void;
}

export interface BarProps {
  d: JobDetail; place: BarPlace; compact: boolean; act: Acts; followUp: ReturnType<typeof useFollowUp>; last: TimedKey;
  /** Apply for me may start this job. */
  canApply: boolean;
  /** Apply for me is on, whatever this job is. */
  applyOn?: boolean;
  /** The job's open apply run can be shown. */
  runOpen: boolean;
  /** A moved copy still listed as waiting for your OK: it takes Same job too. */
  listedCopy: boolean;
  /** Which of the menu's run actions this job has, and which are busy. */
  runs: { read: boolean; research: boolean; score: boolean; busy: boolean; sending: boolean };
}

// A narrow bar leaves the keys out, sooner at a large text size (rem).
const NARROW = '@max-[43.75rem]:hidden';
// A least height, not a height: at a large text size a label may take two lines rather than be cut.
const H = (compact: boolean) => cn('h-auto max-w-full whitespace-normal', compact ? 'min-h-11' : 'min-h-9');
const stageName = (s: Status) => (s === 'ingested' ? 'Inbox' : statusLabel(s));

/** The stages this job can move to, back to the Inbox, then the four ways an application ends. */
export function stageItems(d: JobDetail, act: Pick<Acts, 'move' | 'finish'>): Item[] {
  const back = d.status === 'snoozed' ? (d.snoozedFrom ?? 'ingested') : null;
  const to = (s: Status, label: string, hint?: string): Item => ({ label, hint: s === back ? 'where it was' : hint, onSelect: () => act.move(s) });
  // A copy the AI moved to Done is answered (Same job, Different job), not moved back by hand: the server refuses it.
  const stages = STATUSES.filter((s) => !isSystemStatus(s) && s !== 'snoozed' && s !== 'done' && canMove(d.status, s)).map((s) => to(s, statusLabel(s)));
  if (canMove(d.status, 'ingested') && !d.moved) stages.push(to('ingested', 'Back to Inbox', d.status === 'done' ? 'clears the outcome' : undefined));
  // Snoozed from the Inbox, so never applied for: it can still be passed on.
  if (back === 'ingested' && canMove(d.status, 'done')) stages.push({ label: 'Pass', onSelect: () => act.finish('passed') });
  // A job still in the Inbox was never applied to: passing on it is its one way out, and it has its own button.
  if (isSystemStatus(d.status) || !canMove(d.status, 'done')) return stages;
  const ends: [Ended, string][] = [['accepted', 'accepted'], ['rejected', 'rejected'], ['noReply', 'no reply'], ['withdrew', 'I withdrew']];
  return [...stages, ...(stages.length ? [{ sep: true } as const] : []), ...ends.map(([e, label]): Item => ({ label: `Finish: ${label}`, onSelect: () => act.finish(e) }))];
}

function snoozeItems(act: Acts): Item[] {
  return [
    ...snoozeChoices(Date.now()).map((c): Item => ({ label: c.label, onSelect: () => act.snooze(c.key) })),
    { sep: true },
    { label: 'Pick a date and time…', onSelect: () => act.specify('main') },
    { label: 'Until I bring it back', onSelect: () => act.snooze('forever') },
  ];
}

const Post = ({ d, compact, icon, roomy, className }: { d: JobDetail; compact: boolean; /** The icon alone; the words stay in its name. */ icon?: boolean; /** A bar with many buttons: the words come back only where there is more room. */ roomy?: boolean; className?: string }) => {
  const to = openPostOf(d, useRemoved(d.id));
  return to && (
    <Button variant="outline" className={cn(H(compact), icon && compact && 'w-11', className)} data-key="o" asChild>
      <a href={to.href} target="_blank" rel="noopener noreferrer" title={to.label} aria-label={to.label}>
        {(icon || !compact) && <ExternalLinkIcon />}<span className={icon ? 'sr-only' : compact ? undefined : roomy ? '@max-[820px]:sr-only' : '@max-[700px]:sr-only'}>Open post</span>
      </a>
    </Button>
  );
};

/** The bell and the date: opens the follow-up menu. `word`: the words beside it on a wide bar. */
function Bell({ d, compact, act, followUp, word }: BarProps & { word: boolean }) {
  const day = d.followUpOn && dayLabel(d.followUpOn, false);
  return (
    <ActionMenu label={`Follow up with ${jobInSentence(d)}`} align="start" items={followItems(d, followUp, act.followDialog)}
      trigger={(
        <Button variant="outline" className={cn(H(compact), compact && !day && 'w-11')} aria-label={day ? `Follow up ${day}. Change` : 'Set a follow-up'} title={day ? `Follow up ${day}${d.followUpReason ? `: ${d.followUpReason}` : ''}` : 'Set a follow-up'} data-act="bell">
          <BellIcon />
          {word && !compact && <span className="@max-[700px]:hidden">{day ? 'Follow up' : 'Set a follow-up'}</span>}
          {day && <span>{day}</span>}
          {word && <ChevronDownIcon />}
        </Button>
      )} />
  );
}

const change = (compact: boolean) => (p: TriggerProps) => <Button variant="outline" className={H(compact)} data-snooze-from="change" data-act="delay" {...p}><AlarmClockIcon className="@max-[400px]:hidden" />Change date</Button>;

const STOPS = 'button:not([disabled]), a[href]';
/** The bar as `role="toolbar"` promises it: one Tab stop, and arrow keys, Home and End between its buttons. `on`: false draws the line without
 * the role (a job still being read has only Close). */
export function Toolbar({ on, label, className, children }: { on: boolean; label: string; className: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const at = useRef<HTMLElement | null>(null);
  const stops = () => [...(ref.current?.querySelectorAll<HTMLElement>(STOPS) ?? [])];
  const roving = () => {
    const all = stops();
    const one = at.current && all.includes(at.current) ? at.current : all[0];
    for (const e of all) e.tabIndex = !on || e === one ? 0 : -1;
  };
  useLayoutEffect(roving);
  return (
    <div
      // The bar's buttons are the card's colour, not the page's (all but the filled one).
      ref={ref} {...(on && { role: 'toolbar', 'aria-label': label })} className={cn(className, '[&_[data-variant=outline]:not(:hover):not([aria-expanded=true])]:bg-card')}
      // A menu's own events come through here too (React's tree): only what is on the bar counts.
      onFocus={(e) => { if (e.currentTarget.contains(e.target)) { at.current = e.target; roving(); } }}
      onKeyDown={(e) => {
        const all = stops(), i = all.indexOf(e.target as HTMLElement);
        const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? -1 : null;
        if (!on || i < 0 || to === null) return;
        e.preventDefault();
        all.at(to % all.length)?.focus();
      }}
    >
      {children}
    </div>
  );
}

/** The buttons of the job's place: what ends it, what delays it, the post, then the main step. At most one is filled. */
export function PlaceButtons(p: BarProps) {
  const { d, place, compact, act, followUp, last, canApply, runOpen, listedCopy, runs } = p;
  const answering = useAnswering();
  const name = jobInSentence(d);
  const h = H(compact);
  // The job's open apply run is the step to take where the place has one.
  const run = runOpen && <Button key="run" className={h} onClick={act.openRun}>Open run</Button>;
  const applied = (main: boolean) => <Button key="applied" data-key="a" variant={main ? 'default' : 'outline'} className={cn(h, compact && 'flex-1')} disabled={runs.sending} onClick={act.applied}>I applied<Kbd k="A" className={NARROW} /></Button>;
  switch (place) {
    case 'decide': case 'applying':
      return (
        <>
          {d.status === 'ingested' && <Button key="pass" variant="outline" className={cn(h, compact && 'flex-1')} data-key="p" onClick={act.pass}><BanIcon />Pass<Kbd k="P" className={NARROW} /></Button>}
          {SNOOZABLE.includes(d.status) && (compact
            ? <SnoozeMenu key="snooze" company={name} onPick={act.snooze} onSpecify={() => act.specify('main')} trigger={(t) => <Button variant="outline" className={cn(h, 'w-11')} aria-label="Snooze" title="Snooze" data-snooze-from="main" data-act="delay" data-key="s" {...t}><AlarmClockIcon /></Button>} />
            : <SnoozeSplit key="snooze" labelled company={name} last={last} onPick={act.snooze} onSpecify={() => act.specify('chevron')} />)}
          {!(compact && canApply) && <>{!d.archived && <Bell key="bell" {...p} word={false} />}<Post key="post" d={d} compact={compact} icon={compact || canApply} roomy /></>}
          {run}
          {d.status === 'ingested' && applied(!canApply && !runOpen)}
          {canApply && <Button key="apply" className={cn(h, compact && 'flex-1')} disabled={runs.sending} onClick={act.applyForMe}>Apply for me</Button>}
        </>
      );
    case 'follow': {
      // Moving on from here: the stages after this one, up to an offer; then the employer's no.
      const next = (['screening', 'interviewing', 'offered'] as const).filter((s) => STATUSES.indexOf(s) > STATUSES.indexOf(d.status));
      const replies: Item[] = [
        ...next.map((s): Item => ({ label: s === 'offered' ? 'They made an offer' : `Moving to ${s}`, onSelect: () => act.move(s) })),
        ...(next.length ? [{ sep: true } as const] : []),
        { label: 'They said no', onSelect: () => act.finish('rejected') },
      ];
      return (
        <>
          <Button key="noreply" variant="outline" className={h} onClick={() => act.finish('noReply')}>No reply, close</Button>
          {!d.archived && <span key="later" className="inline-flex max-w-full gap-px">
            <Button variant="outline" className={cn(h, !compact && 'rounded-r-none')} data-act="delay" disabled={followUp.pending} title="Follow up in 1 week" onClick={() => followUp.inDays(7)}>
              {!compact && <BellIcon />}Follow up in <span aria-hidden="true">1w</span><span className="sr-only">1 week</span>
            </Button>
            {!compact && <ActionMenu label={`Follow up with ${name}`} items={followItems(d, followUp, act.followDialog)} trigger={<Button variant="outline" size="icon-lg" className="h-auto min-h-9 rounded-l-none" data-act="bell" aria-label="Follow up at another time" title="Follow up at another time"><ChevronDownIcon /></Button>} />}
          </span>}
          {!compact && <Post key="post" d={d} compact={compact} />}
          {run}
          <ActionMenu key="replied" label={`What did ${name} say?`} items={replies} trigger={<Button className={cn(h, compact && 'flex-1')}>They replied</Button>} />
        </>
      );
    }
    case 'stage':
      return (
        <>
          <ActionMenu key="stage" label={`Move ${name} to`} align="start" items={stageItems(d, act)}
            trigger={<Button variant="outline" className={cn(h, compact && 'flex-1')} aria-label={`Stage: ${statusLabel(d.status)}. Change`} data-act="stage">{statusLabel(d.status)}<ChevronDownIcon /></Button>} />
          {!d.archived && <Bell key="bell" {...p} word />}
          <Post key="post" d={d} compact={compact} />
          {run}
        </>
      );
    case 'snoozed':
      return (
        <>
          <SnoozeMenu key="change" company={name} trigger={change(compact)} onPick={act.snooze} onSpecify={() => act.specify('change')} />
          {/* The icon alone on a phone: "Move back to Interviewing" needs the room. */}
          <Post key="post" d={d} compact={compact} icon={compact} />
          {run}
          <Button key="wake" variant={runOpen ? 'outline' : 'default'} className={cn(h, compact && 'flex-1')} disabled={runs.sending} onClick={() => act.move(d.snoozedFrom ?? 'ingested')}>Move back to {stageName(d.snoozedFrom ?? 'ingested')}</Button>
        </>
      );
    case 'filtered':
      return (
        <>
          <Button key="keep" variant="outline" className={h} disabled={runs.sending} onClick={act.keepOut}><Trash2Icon />Keep out</Button>
          <Post key="post" d={d} compact={compact} />
          <Button key="movein" className={cn(h, compact && 'flex-1')} disabled={runs.sending} onClick={act.moveIn}><Undo2Icon />Move to Inbox</Button>
        </>
      );
    case 'copy': {
      // The server refuses every answer on an archived job ("Restore the job first").
      const answer = !d.archived;
      // Several look-alikes are answered on the card's rows; the bar has the one answer for all of them.
      const { rows, open, saidSame } = lookState(d);
      if (rows.length >= 2) {
        const can = open.filter((l) => l.canDifferent).length; // the server's own: a closed or flagging look is no Different
        const ask = answer && !saidSame && !d.lookProgress && can > 0;
        const unchecked = open.filter((l) => l.state === 'unchecked').length;
        return (
          <>
            {ask && unchecked > 0 && <p key="unchecked" className="w-full text-sm">{copy.looks.notCheckedN(unchecked)}</p>}
            <Post key="post" d={d} compact={compact} />
            {ask && <Button key="all" variant={rows.every((l) => l.state === 'unchecked') ? 'outline' : 'default'} className={cn(h, compact && 'flex-1')} disabled={runs.sending || answering} onClick={act.differentAll}><Undo2Icon />{copy.looks.allLabel(rows.length, can)}</Button>}
          </>
        );
      }
      return (
        <>
          {answer && (d.stopped || listedCopy) && <Button key="same" variant="outline" className={h} disabled={runs.sending || answering} onClick={act.same}>Same job</Button>}
          <Post key="post" d={d} compact={compact} />
          {answer && !saidSame && <Button key="different" className={cn(h, compact && 'flex-1')} disabled={runs.sending || answering} onClick={act.different}><Undo2Icon />Different job</Button>}
        </>
      );
    }
    case 'finished':
      return (
        <>
          <Post key="post" d={d} compact={compact} />
          {run}
          {canMove(d.status, 'ingested') && !d.moved && <Button key="reopen" variant="outline" className={h} disabled={runs.sending} onClick={() => act.move('ingested')}>Move back to Inbox</Button>}
        </>
      );
    // A job that could not be read, or is being read: the post itself is what the person needs.
    case 'none': return <Post d={d} compact={compact} />;
  }
}

/** The menu's entries: everything the buttons of this place (at this width) do not have. */
export function moreItems(p: BarProps, removed: ReturnType<typeof useRemoved>): Item[] {
  const { d, place, compact, act, followUp, canApply, runs } = p;
  const first = place === 'decide' || place === 'applying';
  const items: Item[] = [];
  const hidPost = compact && (place === 'follow' || (first && canApply));
  const post = hidPost ? openPostOf(d, removed) : null;
  if (post) items.push({ label: 'Open post', href: post.href, title: post.label });
  items.push({ label: 'Ask about this job', key: 'C', onSelect: act.ask });
  const hasFollow = !d.archived && (place === 'stage' || (first && !(compact && canApply)) || (place === 'follow' && !compact));
  if (!hasFollow) {
    // Up next leaves out Done and archived jobs, so there a date the job already has can only be cleared.
    if (d.status !== 'done' && !d.archived) items.push({ label: d.followUpOn ? `Follow up ${dayLabel(d.followUpOn, false)}` : 'Set a follow-up', sub: followItems(d, followUp, act.followDialog) });
    else if (d.followUpOn) items.push({ label: 'Clear follow-up', onSelect: () => followUp.save(null) });
  }
  if (SNOOZABLE.includes(d.status) && (place === 'follow' || place === 'stage')) items.push({ label: 'Snooze', sub: snoozeItems(act) });
  if (place !== 'stage') {
    const stages = stageItems(d, act);
    if (stages.length) items.push({ label: 'Change stage or finish', sub: stages });
  }
  const more: Item[] = [
    ...(runs.read ? [{ label: 'Read the post again', disabled: runs.busy, onSelect: act.read }] : []),
    ...(runs.research ? [{ label: d.researchSkipped ? 'Research now' : 'Research the company again', disabled: runs.busy, onSelect: act.research }] : []),
    ...(runs.score ? [{ label: 'Score again', disabled: runs.busy, onSelect: act.score }] : []),
  ];
  return [...items, { sep: true }, ...more, ...(more.length ? [{ sep: true } as const] : []), { label: d.archived ? 'Restore' : 'Archive', onSelect: act.archive }];
}

/** The chat button and the "..." menu, after the place's buttons (in the job's own top line in the phone layout). */
export function JobTools(p: BarProps) {
  const { d, compact, act, applyOn } = p;
  const chatOn = useContext(ChatOn).on === d.id;
  const removed = useRemoved(d.id);
  const name = jobInSentence(d);
  const size = compact ? 'size-11' : 'size-9';
  return (
    <>
      {/* The menu has it too, so a narrow bar with Apply for me on leaves it there to stay on one line: by the setting, not by the job,
          or Next would move from one job to the next. */}
      <Button variant="ghost" className={cn(size, chatOn && 'bg-accent', !compact && applyOn && '@max-[700px]:hidden')} aria-label={`Ask about ${name}`} title="Ask about this job" aria-pressed={chatOn} data-key="c" onClick={act.ask}><MessageCircleIcon /></Button>
      <ActionMenu label={`More actions for ${name}`} items={moreItems(p, removed)} trigger={<Button variant="ghost" className={size} data-act="more" aria-label={`More actions for ${name}`} title="More actions"><MoreHorizontal /></Button>} />
    </>
  );
}
