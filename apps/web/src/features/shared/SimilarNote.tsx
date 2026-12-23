import { InfoIcon } from 'lucide-react';
import type { JobSummary } from '@jh/shared';
import { companyLabel, shortDate } from '@/lib/format';
import { NoteBox, OtherLink } from './DuplicateNote';

// A non-blocking note naming the newest applied job at the company under another role.
export function SimilarNote({ job: j, onOpen, info }: { job: JobSummary; onOpen: (id: number) => void; /** Blue, with the (i): information on the job's own view. */ info?: boolean }) {
  const o = j.similarApplied;
  if (!o) return null;
  const h = o.history ?? [];
  const applied = h.find((x) => x.kind === 'applied');
  const rejected = h.find((x) => x.kind === 'done' && x.outcome === 'Rejected');
  const when = [applied && `applied ${shortDate(applied.at)}`, rejected && `rejected ${shortDate(rejected.at)}`].filter(Boolean).join(', ');
  return (
    <NoteBox info={info}>
      {info && <InfoIcon aria-hidden className="mr-1.5 inline size-4 align-text-bottom text-new" />}
      {rejected ? 'You were rejected for another' : 'You applied for another'} {companyLabel(o)} role: <OtherLink o={o} onOpen={onOpen} text={o.title} />{when && ` - ${when}`}.
    </NoteBox>
  );
}
