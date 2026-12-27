import { useRef, useState } from 'react';
import { copy, localDay, SEARCH_EVERY, type LastCheck } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useJobs, useLostSave, usePatchProfile, usePostCheck, useRunPostCheck } from '@/api/hooks';
import { clock, plural, shortDate } from '@/lib/format';
import { toast } from '@/lib/messages';
import { Act, LINE_DEBOUNCE_MS, saved as saidSaved, SELECT, SettingRow, undoable } from './SettingRow';

type Every = (typeof SEARCH_EVERY)[number] | null;
const LABEL = 'Filter out jobs whose post has closed';
const EVERY_LABEL: Record<(typeof SEARCH_EVERY)[number], string> = { 12: 'Every 12 hours', 24: 'Every day', 72: 'Every 3 days', 168: 'Every week' };
const when = (at: string) => `${localDay(new Date(at)) === localDay() ? 'today' : shortDate(at)} at ${clock(at)}`;
const found = ({ closed, checked }: LastCheck, posts: string) => (closed ? posts : checked ? 'none closed' : 'none checked');

/** How often To decide's posts are checked for having closed, what the last check found, and Check now. */
export function StillOpen({ saved, onSignIn }: { saved: Every; onSignIn: () => void }) {
  const put = usePatchProfile();
  const back = usePatchProfile(); // the Undo's own: a refused one is said in its message, not as a lost save
  const track = useLostSave();
  // The select is never disabled (that drops keyboard focus), so the choice is a draft that saves once, after the last change.
  const [draft, setDraft] = useState<Every | undefined>(undefined);
  const shown = draft === undefined ? saved : draft;
  // What the timer compares with, as it is when it fires.
  const stored = useRef({ saved, pending: put.isPending });
  stored.current = { saved, pending: put.isPending || back.isPending };
  // What was stored before this run of saves: its one Undo goes back there, though a later save replaced an earlier one's value.
  const before = useRef<Every | undefined>(undefined);
  const offerUndo = (now: Every) => {
    const was = before.current;
    before.current = undefined;
    if (was === undefined) return;
    if (was === now) saidSaved(LABEL, 'post-check');
    else undoable(LABEL, 'post-check', () => back.mutateAsync({ closedEveryHours: was, expect: { closedEveryHours: now } }));
  };
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const change = (v: string) => {
    const next = v === 'off' ? null : (Number(v) as Every);
    setDraft(next);
    const s = track('post-check-save', "Couldn't save how often posts are checked. Your change was undone.");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (next === stored.current.saved && !stored.current.pending) { put.reset(); setDraft(undefined); offerUndo(next); return; }
      // mutateAsync, not mutate's callbacks: those fire only for the newest call, and an older queued save settles on its own.
      put.mutateAsync({ closedEveryHours: next })
        .then((was) => {
          if (before.current === undefined) before.current = was.closedEveryHours;
          if (s.newest()) offerUndo(next);
        }, s.failed)
        .finally(() => { if (s.newest()) { before.current = undefined; setDraft(undefined); } });
    }, LINE_DEBOUNCE_MS);
  };
  const failed = put.isError && draft === undefined;

  // Spoken only: a round's start and its result. `n` draws the same words again as new ones.
  const [said, setSaid] = useState({ n: 0, text: '' });
  const say = (text: string) => setSaid((s) => ({ n: s.n + 1, text }));
  const { data } = usePostCheck({
    started: (of) => { if (shown !== null) say(`Checking ${plural(of, 'job')}.`); },
    // A failed one is said by its error line. Turned off, the round was stopped.
    finished: (last) => { if (shown !== null && !last.failed) say(`Check done: ${found(last, `${plural(last.closed, 'post')} closed`)}.`); },
  });
  const unchecked = useJobs().data?.linkedinUnchecked;
  const run = useRunPostCheck();
  const last = data?.last;
  const running = data?.running;
  const status = shown === null ? 'Off. Closed posts stay in To decide.'
    : !data ? null
    : running?.of ? `Checking ${running.n} of ${running.of}, about ${plural(running.minutesLeft, 'minute')} left.`
    : last?.failed ? `Last check ${when(last.at)}: failed.`
    : !data.eligible ? 'Nothing in To decide to check.'
    : last ? `Last check ${when(last.at)}: ${found(last, `${last.closed} closed`)}.`
    : null;
  return (
    <div data-still-open>
      <SettingRow id="post-check" label={LABEL} width="w-auto" text="basis-64 max-[839px]:basis-64"
        hint={<>They move to Filtered in your Inbox, with the reason.{status && <span data-status className="block">{status}</span>}</>}
        below={
          <>
            {shown !== null && !!unchecked && (
              <p role="alert" className="text-mid">LinkedIn is signed out: {unchecked} not checked. <Button type="button" variant="link" className="h-auto p-0 underline max-[839px]:min-h-11 [@media(height<480px)]:min-h-11" onClick={onSignIn}>Sign in</Button></p>
            )}
            {shown !== null && data?.blocked.map((b) => <p key={b.site} className="text-muted-foreground">{b.site} blocked the check: {b.n} not checked.</p>)}
            {shown !== null && !running && last?.failed && <p role="alert" className="text-destructive">Couldn't check the posts. Nothing was moved.</p>}
            {failed && <p id="post-check-m" role="alert" className="text-destructive">Couldn't save. Your change was undone.</p>}
          </>
        }>
        <div className="flex flex-wrap items-center gap-2">
          {shown !== null && data && (
            <Act className="min-w-26" busy={!!running || run.isPending || draft !== undefined || !data.eligible}
              onClick={() => run.mutate(undefined, { onSuccess: (r) => { if (r?.started === 0) toast(copy.closedPost.nothingAgain); }, onError: (e) => toast.error(e.message) })}>{running ? 'Checking…' : 'Check now'}</Act>
          )}
          <select id="post-check" value={shown ?? 'off'} aria-describedby={failed ? 'post-check-h post-check-m' : 'post-check-h'} className={SELECT} onChange={(e) => change(e.target.value)}>
            {SEARCH_EVERY.map((h) => <option key={h} value={h}>{EVERY_LABEL[h]}</option>)}
            <option value="off">Off</option>
          </select>
        </div>
      </SettingRow>
      <p role="status" className="sr-only">{said.text && <span key={said.n}>{said.text}</span>}</p>
    </div>
  );
}
