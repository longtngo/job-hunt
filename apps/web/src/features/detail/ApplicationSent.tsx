import { useId, useState } from 'react';
import type { JobDetail } from '@jh/shared';
import { useApplyEnabled } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Fields } from '@/features/applying/PanelCards';
import { clock, dateTime, plural } from '@/lib/format';

/** What the agent sent for this job (its newest submitted run), above Interview rounds. Values come as recorded: a secret reads "(hidden)". */
export function ApplicationSent({ d, onOpenRun }: { d: JobDetail; onOpenRun: (runId: number, jobId: number) => void }) {
  const id = useId();
  const applyOn = useApplyEnabled(); // off: the run panel is hidden, so the step log has nowhere to open
  // A run the user confirmed went through has a record but may have no screenshot: the route 404s and the image goes.
  const [noShot, setNoShot] = useState(false);
  if (!d.applyRecord) return null;
  const { runId, at, record: r } = d.applyRecord;
  const took = r.tookControl === 1 ? ', took control once' : r.tookControl > 1 ? `, took control ${r.tookControl} times` : '';
  const pages = [...new Set(r.fields.map((f) => f.page))];
  return (
    <section aria-labelledby={id} className="grid grid-cols-[minmax(0,1fr)] gap-2 rounded-lg bg-muted p-4 [&+section]:pt-6">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 id={id} className="text-sm font-semibold">Application sent by the app</h3>
        <span className="ml-auto text-xs text-muted-foreground">{dateTime(at)}</span>
      </div>
      <div className="text-xs [overflow-wrap:anywhere] text-muted-foreground">{`Sent to ${r.host} · ${plural(r.pages, 'page')} · ${plural(r.fields.length, 'field')} · you answered ${r.answered}${took}`}</div>
      {!noShot && (
        <figure className="overflow-hidden rounded-md border">
          <img alt="Final page" src={`/api/apply/runs/${runId}/screenshot`} className="block w-full bg-background" onError={() => setNoShot(true)} />
          <figcaption className="border-t px-2 py-1 text-[11px] text-muted-foreground">Final page, {clock(at)}</figcaption>
        </figure>
      )}
      {pages.map((p) => (
        <section key={p} aria-label={`Page ${p}`}>
          <h4 className="text-xs font-semibold text-muted-foreground">Page {p}</h4>
          <Fields fields={r.fields.filter((f) => f.page === p)} />
        </section>
      ))}
      <div className="flex flex-wrap gap-1.5">
        <Button variant="outline" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[839px]:min-h-11 bg-background" asChild><a href={`/api/apply/runs/${runId}/record`} download>Download the record (JSON)</a></Button>
        {applyOn && <Button variant="outline" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[839px]:min-h-11 bg-background" onClick={() => onOpenRun(runId, d.id)}>Open the run&apos;s step log</Button>}
      </div>
    </section>
  );
}
