import { BREAKDOWN_KEYS, type JobSummary } from '@jh/shared';
import { companyLabel } from '@/lib/format';
import { cn } from '@/lib/utils';
import { MetaLine, NewChip, WokeBadge } from '@/features/shared/MetaLine';
import { DuplicateNote } from '@/features/shared/DuplicateNote';
import { SimilarNote } from '@/features/shared/SimilarNote';
import { Progress } from '@/features/shared/Progress';
import { HandLine, handLineShown } from '@/features/shared/HandLine';
import { RatedBadge } from '@/features/shared/RatedBadge';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { ChatButton } from '@/features/chat/ChatButton';

// `draggable` only styles the cursor; Column's dnd-kit wrapper does the dragging.
export interface JobCardProps { job: JobSummary; onOpen: (id: number) => void; draggable: boolean; selected?: boolean; noProfile?: boolean; onChat?: (jobId: number) => void }

export function JobCard({ job: j, onOpen, draggable, selected, noProfile, onChat }: JobCardProps) {
  const working = !!j.progress || !!j.error;
  const initial = j.status === 'initialized';
  return (
    <article
      data-job-id={j.id}
      tabIndex={0}
      onClick={() => onOpen(j.id)}
      onKeyDown={(e) => {
        // preventDefault: the panel opens and focuses its status menu within this keydown, and the Enter's keypress would click it open.
        if (e.target === e.currentTarget && e.key === 'Enter') { e.preventDefault(); onOpen(j.id); }
      }}
      className={cn('grid grid-cols-[46px_1fr] overflow-hidden rounded-lg border bg-card hover:border-primary/45', draggable ? 'cursor-grab' : 'cursor-pointer', selected && 'border-primary ring-1 ring-primary')}
    >
      <ScoreTile score={j.score} yours={j.ratedByYou === BREAKDOWN_KEYS.length} stale={j.stale} noProfile={!!noProfile && j.score == null} ingest={!!j.progress && !j.error && initial} error={!!j.error && initial} label={handLineShown(j) ? 'no score' : undefined} className="text-[19px]" />
      <div className="min-w-0 px-2.5 pt-2 pb-2.5">
        <div className="flex items-start gap-1.5">
          <div className="line-clamp-2 min-w-0 break-words font-semibold" title={companyLabel(j)}>{companyLabel(j)}</div>
          {j.isNew && <NewChip />}
          {j.wokeAt && <WokeBadge id={j.id} />}
          {onChat && <ChatButton jobId={j.id} company={companyLabel(j)} hasChat={j.hasChat} onChat={onChat} />}
        </div>
        <div className="line-clamp-2 text-[13px]">{j.title}</div>
        {!(working && initial) && <><MetaLine job={j} /><RatedBadge job={j} /></>}
        <HandLine job={j} noProfile={noProfile} />
        {working && <Progress job={j} onFix={onOpen} />}
        <DuplicateNote job={j} onOpen={onOpen} />
        <SimilarNote job={j} onOpen={onOpen} />
      </div>
    </article>
  );
}
