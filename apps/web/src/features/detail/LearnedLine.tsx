import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { copy, type JobDetail } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/api/client';
import { useLostSave, useRun, useSetAdjust } from '@/api/hooks';
import { focusLost } from '@/lib/return-focus';
import { cn } from '@/lib/utils';
import { criterionName } from './Sections';

const L = copy.learning;
const f1 = (n: number) => n.toFixed(1);
const Link = (p: { onClick: () => void; children: string }) => <Button variant="link" size="sm" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[839px]:min-h-11 p-0 text-left text-sm underline" onClick={p.onClick}>{p.children}</Button>;

/** The line above the breakdown saying whether and how your ratings moved the score. A moved score is one line that opens to the reasons. */
export function LearnedLine({ d, onLearned }: { d: JobDetail; onLearned: () => void }) {
  const adjust = useSetAdjust();
  const run = useRun({ silent: true });
  const [err, setErr] = useState<unknown>(null);
  const [open, setOpen] = useState(false);
  const track = useLostSave();
  const box = useRef<HTMLDivElement>(null);
  // Set by a press: the button pressed goes away once the job re-scores, and focus left on nothing then goes to the line, until the
  // user moves it out of the line.
  const keep = useRef(false);
  const out = useRef(false); // a ref, not isPending: a second click lands before the render that would show the first one pending
  useEffect(() => { if (keep.current && focusLost(box.current)) box.current?.focus(); });
  const l = d.learning;
  if (!l) return null;
  // Presses while one is out are ignored, never disabled: a disabled button drops the focus it holds.
  const press = (send: () => Promise<unknown>) => () => {
    if (out.current) return;
    out.current = keep.current = true;
    setErr(null);
    // Failing after the panel closed (or the Why collapsed), it can only say so in a toast.
    const t = track(`learned-${d.id}`, L.lineError);
    send().catch((e) => { if (t.alive()) setErr(e); t.failed(); }).finally(() => { out.current = false; });
  };
  const setAdjust = (on: boolean) => press(() => adjust.mutateAsync({ id: d.id, adjust: on }));
  // Hidden while a pipeline step runs: that run ends in a score already (the card shows its step).
  // Keyed, each of these links: a pressed one goes away rather than being reused (renamed) for the next line's link in its place,
  // so the focus it held is lost and handed to the line.
  const rescore = !d.progress && <Link key="rescore" onClick={press(() => run.mutateAsync({ id: d.id, kind: 'score' }))}>{L.rescore}</Link>;
  const seeLearned = <Link key="seeLearned" onClick={onLearned}>{L.seeLearned}</Link>;
  const gone = 'deletedGone' in l && l.deletedGone && <div className="mt-1 text-xs">{L.deletedGone(l.deletedGone)}</div>;
  let body: React.ReactNode;
  if (l.kind === 'adjusted') {
    const moved = l.before == null || f1(l.before) === f1(l.after) ? null : l.after > l.before ? 'Raised' : 'Lowered';
    body = (
      <>
        <button type="button" aria-expanded={open} className="flex min-h-9 w-full items-center gap-2 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-[839px]:min-h-11" onClick={() => setOpen(!open)}>
          <ChevronRight aria-hidden className={cn('size-4 shrink-0 text-muted-foreground', open && 'rotate-90')} />
          <span className="min-w-0">{moved ? <>{moved} from <b className="tabular-nums">{f1(l.before!)}</b> to <b className="tabular-nums">{f1(l.after)}</b></> : `Adjusted ${l.items.map((i) => criterionName(i.criterion).toLowerCase()).join(', ')}`} by what it learned from you</span>
        </button>
        {open && (
          <div className="pl-6">
            <ul data-testid="adjusted" className="list-disc pl-4">
              {l.items.map((i) => <li key={i.criterion} className="mt-1 wrap-anywhere"><b>{`${criterionName(i.criterion).toLowerCase()} ${L.move(i.criterion, i.net).split(' ').at(-1)}`}</b>, {i.because}</li>)}
            </ul>
            <div className="mt-1 flex flex-wrap items-center gap-x-4">{[seeLearned, <Button key="dont" variant="link" size="sm" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[839px]:min-h-11 p-0 text-left text-sm underline" onClick={setAdjust(false)}>{L.dontAdjust}</Button>]}</div>
          </div>
        )}
        {l.deletedShaped && <div className="mt-1 pl-6">{L.deletedShaped} {rescore}</div>}
        {l.dropped && <div className="mt-1 pl-6 text-mid">{L.matchedOnly(l.dropped.within)}</div>}
      </>
    );
  }
  else if (l.kind === 'deletedOnly') body = <>{L.deletedShaped} {rescore}</>;
  else if (l.kind === 'noAdjust') body = <>{L.noAdjust[l.state]} {l.state === 'done' ? <Link key="adjustAgain" onClick={setAdjust(true)}>{L.adjustAgain}</Link> : l.state === 'rescore' && rescore}</>;
  else if (l.kind === 'below') body = <>{L.below(l.rated)} {seeLearned}{gone}</>;
  else if (l.kind === 'nothing' || l.kind === 'off' || l.kind === 'noPrefs' || l.kind === 'scoredBefore') body = <>{L[l.kind]} {l.kind === 'scoredBefore' && rescore}{gone}</>;
  else return null; // a kind this page does not know says nothing rather than something wrong
  return (
    <div ref={box} tabIndex={-1} data-testid="learned-line" onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) keep.current = false; }}
      className={cn('mt-4 rounded-md outline-none', l.kind === 'adjusted' ? 'border-t pt-3' : 'bg-background px-3 py-2 text-muted-foreground')}>
      {body}
      {/* In the panel, not a toast: the modal sheet hides the toasts from screen readers. A refusal (4xx) says why. */}
      {err != null && <p role="alert" className="mt-2 text-xs text-lo">{err instanceof ApiError && err.status < 500 ? err.message : L.lineError}</p>}
    </div>
  );
}
