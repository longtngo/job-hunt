import { useEffect, useRef, type MouseEvent } from 'react';
import { RESEARCH_TTL_DAYS } from '@jh/shared';
import { useCompany, useOnce, useRun } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Insights, InsightsSkeleton } from '@/features/detail/Insights';
import { shortDate } from '@/lib/format';
import { toast } from '@/lib/messages';
import { focusLost } from '@/lib/return-focus';

const H = 'h-9 max-[839px]:h-11 [@media(height<480px)]:h-11';
/** What is known about a company, for all its jobs: beside its list, or a phone's page. */
export function CompanyAbout({ company, name, waiting }: { company: string; name: string; /** What the run waits for, when it only waits. */ waiting?: string }) {
  const { data: d, error, refetch } = useCompany(company);
  const run = useRun();
  const r = d?.research;
  const { once, pending } = useOnce(); // two presses in one tick are one
  const held = pending('run') || !!d?.refreshing;
  const asked = useRef<{ done?: string; failed?: string }>(undefined); // what was known when a run was asked for here, until its end is said
  const pressed = useRef<Element>(null); // the button last pressed here, until it goes
  const go = d?.researchJobId == null ? undefined : (e: MouseEvent) => {
    pressed.current = e.currentTarget;
    if (!held) once('run', async () => {
      await run.mutateAsync({ id: d.researchJobId!, kind: 'research', ...(r && { intent: 'refresh' as const }) });
      asked.current = { done: r?.researchedAt, failed: d.researchError?.at };
    });
  };
  const failed = d?.refreshing ? undefined : d?.researchError;
  useEffect(() => {
    if (!asked.current || !d || held) return;
    const said = { id: `company-${company}`, waits: true };
    if (r && r.researchedAt !== asked.current.done) toast(`Research on ${name} is ready.`, said);
    else if (failed && failed.at !== asked.current.failed) toast.error(`Research on ${name} failed.`, said);
    else return;
    asked.current = undefined;
  });
  // The pressed button goes, at once or with a later answer: its focus goes to the heading, unless something else has it by then.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!pressed.current || pressed.current.isConnected) return;
    pressed.current = null;
    if (focusLost(null)) heading.current?.focus({ preventScroll: true });
  });
  const why = failed?.message.trim().replace(/\.+$/, '');
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[808px] px-6 pt-4 pb-8 text-sm max-sm:px-4">
        <h2 ref={heading} data-company-about tabIndex={-1} className="text-xl leading-tight font-semibold wrap-anywhere outline-none">About {name}</h2>
        {!d ? (error ? (
          <div className="mt-3 grid justify-items-start gap-3"><p role="alert">Couldn&apos;t load the research. Your jobs are not affected.</p><Button variant="outline" className={H} onClick={(e) => { pressed.current = e.currentTarget; void refetch(); }}>Try again</Button></div>
        ) : <InsightsSkeleton />)
        : r ? (
          <div className="mt-1 grid grid-cols-[minmax(0,1fr)] gap-4">
            <div className="leading-7 text-muted-foreground">
              Researched {shortDate(r.researchedAt)} · {r.stale ? <span className="text-mid">older than {RESEARCH_TTL_DAYS} days</span> : `kept until ${shortDate(r.keptUntil)}`}{' '}
              {(held || (go && !failed)) && <Button variant="link" className="h-auto p-0 align-baseline underline aria-disabled:no-underline compact:relative compact:after:absolute compact:after:-inset-x-1 compact:after:-inset-y-3" disabled={held} onClick={go}>{held ? (waiting ?? 'Refreshing…') : 'Refresh'}</Button>}
            </div>
            {failed && (
              <div className="flex flex-wrap items-center gap-2 rounded-md bg-mid-soft px-3 py-2 text-mid">
                <span className="min-w-0 flex-1">The last refresh failed: {why}. This is the research from {shortDate(r.researchedAt)}.</span>
                {go && <Button variant="outline" className={`${H} text-foreground`} disabled={held} onClick={go}>Try again</Button>}
              </div>
            )}
            <Insights r={r} />
          </div>
        ) : d.refreshing ? <><p role="status" className="mt-3">{waiting ? `${waiting}.` : `Researching ${name}. This takes about 2 minutes, and you can leave this page.`}</p><InsightsSkeleton /></>
        : (
          <div className="mt-3 grid justify-items-start gap-3">
            <p>{failed ? `Research failed: ${why}.` : `No research on ${name} yet.`}</p>
            {go && <Button className={H} disabled={held} onClick={go}>{failed ? 'Try again' : 'Research'}</Button>}
          </div>
        )}
      </div>
    </div>
  );
}
