import { useState } from 'react';
import { markOf, type FieldSource, type JobDetail, type SentField } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Clamp } from '@/features/shared/Quoted';
import { clock, plural } from '@/lib/format';
import { cn } from '@/lib/utils';

const SOURCE: Record<FieldSource, string> = {
  profile: 'your profile', 'resume-file': 'your resume', saved: 'saved answer', today: 'today', asked: 'you, this run', essay: 'drafted essay',
  'essay-edited': 'your edited draft', drafted: 'drafted by the agent', typed: 'you typed it', guess: 'unsure: guessed', loose: 'unsure: closest option',
  aimed: 'the agent left it', 'left-blank': 'you left it blank',
};

/** Sent fields as a table: label (with its MARKED pill), value and where it came from. Values are text; a secret reads "(hidden)". */
function Fields({ fields }: { fields: SentField[] }) {
  return (
    <table className="w-full border-collapse text-xs">
      <tbody>
        {fields.map((f, i) => {
          const m = markOf(f.source);
          // A field left for its AI text or your AI use: its label is the form's words, quoted, and it may hold nothing.
          const left = f.source === 'aimed' || f.source === 'left-blank';
          const pill = m && <span className="rounded-full bg-mid-soft px-[7px] py-px text-xs font-semibold whitespace-nowrap text-mid">{m}</span>;
          return (
            <tr key={i} data-marked={m ?? undefined}>
              <td className="w-[38%] border-t px-1.5 py-[5px] align-top [overflow-wrap:anywhere] text-muted-foreground">
                {left ? <span className="grid grid-cols-[minmax(0,1fr)]"><Clamp as="span" text={f.label} of="form question" /><span>{pill}</span></span> : <>{f.label}{pill && <> {pill}</>}</>}
              </td>
              <td className={cn('border-t px-1.5 py-[5px] align-top whitespace-pre-wrap [overflow-wrap:anywhere]', m === 'you answered' && 'font-semibold')}>
                {left && !f.value ? '(left blank)' : f.value}<span className="block text-xs font-normal text-muted-foreground">{f.you && !f.value ? SOURCE['left-blank'] : f.source === 'aimed' && f.value ? 'on the form' : (SOURCE[f.source] ?? f.source)}</span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** What Apply for me (removed) sent in one run, under its line of the timeline. Values come as recorded: a secret reads "(hidden)". */
export function ApplicationSent({ sent }: { sent: NonNullable<JobDetail['applyRecords']>[number] }) {
  // A run the user confirmed went through has a record but may have no screenshot: the route 404s and the image goes.
  const [noShot, setNoShot] = useState(false);
  const { runId, at, record: r } = sent;
  const took = r.tookControl === 1 ? ', took control once' : r.tookControl > 1 ? `, took control ${r.tookControl} times` : '';
  const pages = [...new Set(r.fields.map((f) => f.page))];
  return (
    <section aria-label="Application sent by the app" className="grid grid-cols-[minmax(0,1fr)] gap-2 rounded-lg bg-background p-4">
      <div className="text-xs [overflow-wrap:anywhere] text-muted-foreground">{`Sent to ${r.host} · ${plural(r.pages, 'page')} · ${plural(r.fields.length, 'field')} · you answered ${r.answered}${took}`}</div>
      {!noShot && (
        <figure className="overflow-hidden rounded-md border">
          <img alt="Final page" src={`/api/apply/runs/${runId}/screenshot`} className="block w-full bg-card" onError={() => setNoShot(true)} />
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
        <Button variant="outline" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[840px]:min-h-11" asChild><a href={`/api/apply/runs/${runId}/record`} download>Download the record (JSON)</a></Button>
      </div>
    </section>
  );
}
