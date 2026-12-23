import { AlarmClockIcon, ArrowUpRight, BanIcon, BellIcon, ChevronDownIcon, MessageCircleIcon, MoreHorizontal } from 'lucide-react';
import { canMove, isSystemStatus, SNOOZABLE, STATUSES, statusLabel, type Ended, type JobDetail, type DuplicateEntry, type RejectedEntry, type Status } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { dayLabel } from '@/lib/follow-up';
import { jobInSentence } from '@/lib/format';
import { placeOf } from '@/lib/lists';
import { cn } from '@/lib/utils';
import { ActionMenu, type Item } from './ActionMenu';
import { followItems, type useFollowUp } from './FollowUp';
import { SnoozeMenu, SnoozeSplit, type TriggerProps } from './SnoozeMenu';
import { snoozeChoices, type SnoozeKey, type TimedKey } from './snooze';

export interface Lists { rejected: readonly RejectedEntry[]; duplicates?: readonly DuplicateEntry[] }
/** Which set of buttons the bar draws. `none`: a job still being read or that could not be read, whose own box holds its ways out. */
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

/** Everything the bar and the menu can do; the job's view owns the writes. */
export interface Acts {
  pass: () => void; applied: () => void; applyForMe: () => void; openRun: () => void;
  move: (to: Status) => void; finish: (ended: Ended) => void;
  snooze: (key: SnoozeKey) => void; specify: (from: 'main' | 'chevron' | 'change') => void;
  keepOut: () => void; moveIn: () => void; same: () => void; different: () => void;
  followDialog: (focus: 'date' | 'reason') => void;
  ask: () => void; archive: () => void; read: () => void; research: () => void; score: () => void;
}

export interface BarProps {
  d: JobDetail; place: BarPlace; compact: boolean; act: Acts; followUp: ReturnType<typeof useFollowUp>; last: TimedKey;
  /** Apply for me may start this job. */
  canApply: boolean;
  /** The job's open apply run can be shown. */
  runOpen: boolean;
  /** A moved copy still listed as waiting for your OK: it takes Same job too. */
  listedCopy: boolean;
  /** Which of the menu's run actions this job has, and which are busy. */
  runs: { read: boolean; research: boolean; score: boolean; busy: boolean; sending: boolean };
}

const H = (compact: boolean) => (compact ? 'h-11' : 'h-9');
const stageName = (s: Status) => (s === 'ingested' ? 'Inbox' : statusLabel(s));

/** The stages this job can move to, back to the Inbox, then the four ways an application ends. */
export function stageItems(d: JobDetail, act: Pick<Acts, 'move' | 'finish'>): Item[] {
  const back = d.status === 'snoozed' ? (d.snoozedFrom ?? 'ingested') : null;
  const to = (s: Status, label: string, hint?: string): Item => ({ label, hint: s === back ? 'where it was' : hint, onSelect: () => act.move(s) });
  // A copy the AI moved to Done is answered (Same job, Different job), not moved back by hand: the server refuses it.
  const stages = STATUSES.filter((s) => !isSystemStatus(s) && s !== 'snoozed' && s !== 'done' && canMove(d.status, s)).map((s) => to(s, statusLabel(s)));
  if (canMove(d.status, 'ingested') && !d.moved) stages.push(to('ingested', 'Back to Inbox', d.status === 'done' ? 'clears the outcome' : undefined));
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

const Post = ({ d, compact, icon, className }: { d: JobDetail; compact: boolean; /** The icon alone; the words stay in its name. */ icon?: boolean; className?: string }) => d.url !== '' && (
  <Button variant={icon ? 'outline' : 'ghost'} className={cn(H(compact), icon && compact && 'w-11', className)} asChild>
    <a href={d.url} target="_blank" rel="noopener noreferrer" title="Open post">
      {(icon || !compact) && <ArrowUpRight />}<span className={icon ? 'sr-only' : compact ? undefined : '@max-[700px]:sr-only'}>Open post</span>
    </a>
  </Button>
);

/** The bell and the date: opens the follow-up menu. `word`: the words beside it on a wide bar. */
function Bell({ d, compact, act, followUp, word }: BarProps & { word: boolean }) {
  const day = d.followUpOn && dayLabel(d.followUpOn, false);
  return (
    <ActionMenu label={`Follow up with ${jobInSentence(d)}`} align="start" items={followItems(d, followUp, act.followDialog)}
      trigger={(
        <Button variant="outline" className={cn(H(compact), compact && !day && 'w-11')} aria-label={day ? `Follow up ${day}. Change` : 'Set a follow-up'} title={day ? `Follow up ${day}` : 'Set a follow-up'} data-act="bell">
          <BellIcon />
          {word && !compact && <span className="@max-[700px]:hidden">{day ? 'Follow up' : 'Set a follow-up'}</span>}
          {day && <span>{day}</span>}
          {word && <ChevronDownIcon />}
        </Button>
      )} />
  );
}

const change = (compact: boolean) => (p: TriggerProps) => <Button variant="outline" className={H(compact)} data-snooze-from="change" data-act="delay" {...p}><AlarmClockIcon className="@max-[400px]:hidden" />Change date</Button>;

/** The buttons of the job's place: what ends it, what delays it, the post, then the main step. At most one is filled. */
export function PlaceButtons(p: BarProps) {
  const { d, place, compact, act, followUp, last, canApply, runOpen, listedCopy, runs } = p;
  const name = jobInSentence(d);
  const h = H(compact);
  // The job's open apply run is the step to take where the place has one.
  const run = runOpen && <Button key="run" className={h} onClick={act.openRun}>Open run</Button>;
  const applied = (main: boolean) => <Button key="applied" variant={main ? 'default' : 'outline'} className={cn(h, compact && 'flex-1')} disabled={runs.sending} onClick={act.applied}>I applied</Button>;
  switch (place) {
    case 'decide': case 'applying':
      return (
        <>
          {d.status === 'ingested' && <Button key="pass" variant="outline" className={cn(h, compact && 'flex-1')} onClick={act.pass}><BanIcon />Pass</Button>}
          {SNOOZABLE.includes(d.status) && (compact
            ? <SnoozeMenu key="snooze" company={name} onPick={act.snooze} onSpecify={() => act.specify('main')} trigger={(t) => <Button variant="outline" className={cn(h, 'w-11')} aria-label="Snooze" title="Snooze" data-snooze-from="main" data-act="delay" {...t}><AlarmClockIcon /></Button>} />
            : <SnoozeSplit key="snooze" labelled company={name} last={last} onPick={act.snooze} onSpecify={() => act.specify('chevron')} />)}
          {!(compact && canApply) && <><Bell key="bell" {...p} word={false} /><Post key="post" d={d} compact={compact} icon /></>}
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
          <span key="later" className="inline-flex gap-px">
            <Button variant="outline" className={cn(h, !compact && 'rounded-r-none')} data-act="delay" disabled={followUp.pending} title="Follow up in 1 week" onClick={() => followUp.inDays(7)}>
              {!compact && <BellIcon />}Follow up in <span aria-hidden="true">1w</span><span className="sr-only">1 week</span>
            </Button>
            {!compact && <ActionMenu label={`Follow up with ${name}`} items={followItems(d, followUp, act.followDialog)} trigger={<Button variant="outline" size="icon-lg" className="rounded-l-none" aria-label="Follow up at another time" title="Follow up at another time"><ChevronDownIcon /></Button>} />}
          </span>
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
          <Bell key="bell" {...p} word />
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
          <Button key="keep" variant="outline" className={h} disabled={runs.sending} onClick={act.keepOut}>Keep out</Button>
          <Post key="post" d={d} compact={compact} />
          <Button key="movein" className={cn(h, compact && 'flex-1')} disabled={runs.sending} onClick={act.moveIn}>Move to Inbox</Button>
        </>
      );
    case 'copy': {
      // The server refuses every answer on an archived job ("Restore the job first").
      const answer = !d.archived;
      return (
        <>
          {answer && (d.stopped || listedCopy) && <Button key="same" variant="outline" className={h} disabled={runs.sending} onClick={act.same}>Same job</Button>}
          <Post key="post" d={d} compact={compact} />
          {answer && <Button key="different" className={cn(h, compact && 'flex-1')} disabled={runs.sending} onClick={act.different}>Different job</Button>}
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
    case 'none': return null;
  }
}

/** The menu's entries: everything the buttons of this place (at this width) do not have. */
export function moreItems(p: BarProps): Item[] {
  const { d, place, compact, act, followUp, canApply, runs } = p;
  const first = place === 'decide' || place === 'applying';
  const items: Item[] = [];
  const hidPost = compact && (place === 'follow' || (first && canApply));
  if (hidPost && d.url !== '') items.push({ label: 'Open post', href: d.url });
  items.push({ label: 'Ask about this job', onSelect: act.ask });
  const hasFollow = place === 'stage' || (first && !(compact && canApply)) || (place === 'follow' && !compact);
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
  const { d, compact, act, canApply } = p;
  const name = jobInSentence(d);
  const size = compact ? 'size-11' : 'size-9';
  return (
    <>
      {/* The menu has it too, so a narrow bar with Apply for me on leaves it there to stay on one line. */}
      <Button variant="ghost" className={cn(size, !compact && canApply && '@max-[700px]:hidden')} aria-label={`Ask about ${name}`} title="Ask about this job" onClick={act.ask}><MessageCircleIcon /></Button>
      <ActionMenu label={`More actions for ${name}`} items={moreItems(p)} trigger={<Button variant="ghost" className={size} aria-label={`More actions for ${name}`} title="More actions"><MoreHorizontal /></Button>} />
    </>
  );
}
