import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { copy, type JobDetail } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/api/client';
import { useRun, useSetAdjust } from '@/api/hooks';
import { focusLost } from '@/lib/return-focus';
import { useMounted } from '@/lib/use-mounted';
import { cn } from '@/lib/utils';

const L = copy.learning;
const Link = (p: { onClick: () => void; children: string }) => <Button variant="link" size="sm" className="h-auto p-0 text-[13px] underline" onClick={p.onClick}>{p.children}</Button>;

/** The line under the score saying whether and how your ratings moved it (design section 4, Detail line). */
export function LearnedLine({ d, onLearned }: { d: JobDetail; onLearned: () => void }) {
  const adjust = useSetAdjust();
  const run = useRun({ silent: true });
  const [err, setErr] = useState<unknown>(null);
  const mounted = useMounted();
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
    send().catch((e) => (mounted.current ? setErr(e) : toast.error(L.lineError))).finally(() => { out.current = false; });
  };
  const setAdjust = (on: boolean) => press(() => adjust.mutateAsync({ id: d.id, adjust: on }));
  // Hidden while a pipeline step runs: that run ends in a score already (the card shows its step).
  // Keyed, each of these links: a pressed one goes away rather than being reused (renamed) for the next line's link in its place,
  // so the focus it held is lost and handed to the line.
  const rescore = !d.progress && <Link key="rescore" onClick={press(() => run.mutateAsync({ id: d.id, kind: 'score' }))}>{L.rescore}</Link>;
  const seeLearned = <Link key="seeLearned" onClick={onLearned}>{L.seeLearned}</Link>;
  const gone = 'deletedGone' in l && l.deletedGone && <div className="mt-1 text-xs">{L.deletedGone(l.deletedGone)}</div>;
  let body: React.ReactNode;
  if (l.kind === 'adjusted') body = (
    <>
      <span data-testid="adjusted">
        {L.adjustedLead}{l.items.map((i, n) => <span key={i.criterion}>{n > 0 && ', '}<b>{L.move(i.criterion, i.net)}</b> ({i.because})</span>)}.{L.scoreArrow(l.before, l.after)}
      </span> {seeLearned}
      {l.deletedShaped && <div className="mt-1 text-xs">{L.deletedShaped} {rescore}</div>}
      {l.dropped && <div className="mt-1 text-xs text-mid">{L.matchedOnly(l.dropped.within)}</div>}
      <div className="mt-2"><Button size="sm" variant="outline" className="bg-background" onClick={setAdjust(false)}>{L.dontAdjust}</Button></div>
    </>
  );
  else if (l.kind === 'deletedOnly') body = <>{L.deletedShaped} {rescore}</>;
  else if (l.kind === 'noAdjust') body = <>{L.noAdjust[l.state]} {l.state === 'done' ? <Link key="adjustAgain" onClick={setAdjust(true)}>{L.adjustAgain}</Link> : l.state === 'rescore' && rescore}</>;
  else if (l.kind === 'below') body = <>{L.below(l.rated)} {seeLearned}{gone}</>;
  else if (l.kind === 'nothing' || l.kind === 'off' || l.kind === 'noPrefs' || l.kind === 'scoredBefore') body = <>{L[l.kind]} {l.kind === 'scoredBefore' && rescore}{gone}</>;
  else return null; // a kind this page does not know says nothing rather than something wrong
  return (
    <div ref={box} tabIndex={-1} data-testid="learned-line" onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) keep.current = false; }}
      className={cn('mt-2 rounded-md px-3 py-2 text-[13px] outline-none', l.kind === 'adjusted' ? 'bg-accent' : 'bg-muted text-muted-foreground')}>
      {body}
      {/* In the panel, not a toast: the modal sheet hides the toasts from screen readers. A refusal (4xx) says why. */}
      {err != null && <p role="alert" className="mt-2 text-xs text-lo">{err instanceof ApiError && err.status < 500 ? err.message : L.lineError}</p>}
    </div>
  );
}
