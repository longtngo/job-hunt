import { useState } from 'react';
import { copy, isSystemStatus, STATUSES, Status, type JobDetail, type Outcome } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { useJob, usePatchJob, useRun, useSetStatus } from '@/api/hooks';
import { MetaLine, statusLabel } from '@/features/shared/MetaLine';
import { OutcomeDialog } from '@/features/shared/OutcomeDialog';
import { Progress } from '@/features/shared/Progress';
import { ScoreTile } from '@/features/shared/ScoreTile';
import { linkLabel, plural } from '@/lib/format';
import { FailedSource } from './FailedSource';
import { FailureTail } from './RunHistory';
import { Rounds } from './Rounds';
import { Company, companySummary, Description, Notes, Section, SECTIONS, Timeline, Why, type SectionKey } from './Sections';

function Body({ d, onClose }: { d: JobDetail; onClose: () => void }) {
  const [closed, setClosed] = useState<Set<SectionKey>>(new Set());
  const [pending, setPending] = useState(false);
  const run = useRun();
  const patch = usePatchJob();
  const setStatus = useSetStatus();
  const toggle = (k: SectionKey) => setClosed((c) => { const x = new Set(c); if (!x.delete(k)) x.add(k); return x; });
  const rescore = () => run.mutate({ id: d.id, kind: 'score' });
  const sec = (k: SectionKey) => ({ closed: closed.has(k), onToggle: () => toggle(k) });
  // Only an Initialized job is wholly failed or still ingesting (no status, actions or sections yet); past Ingested a re-run's progress or failure shows inline above the sections.
  const working = d.status === 'initialized' && (!!d.error || !!d.progress);
  const readFailed = working && d.error?.run === 'read';

  const head = (
    <div className="sticky top-0 z-10 grid grid-cols-[64px_1fr_auto] items-start gap-3.5 border-b bg-popover px-5 pt-4 pb-3">
      <ScoreTile className="size-16 rounded-xl text-[26px]" score={d.score} stale={d.stale} noProfile={d.noProfile && d.score == null} error={working && !!d.error} ingest={working && !!d.progress && !d.error} />
      <div className="min-w-0">
        <SheetTitle className="text-lg leading-tight">{readFailed ? "Couldn't read this job post" : (d.title ?? (d.company ? 'Job' : linkLabel(d.url)))}</SheetTitle>
        <SheetDescription className={readFailed ? 'break-all' : 'break-words'}>{readFailed ? d.url : d.company}</SheetDescription>
        {!working && <MetaLine job={d} />}
      </div>
      <div className="flex items-center gap-1.5">
        {!working && (
          <Select value={d.status} onValueChange={(v) => (v === 'done' ? setPending(true) : setStatus.mutate({ id: d.id, status: Status.parse(v) }))}>
            <SelectTrigger size="sm" aria-label="Status"><SelectValue /></SelectTrigger>
            <SelectContent>{STATUSES.map((s) => <SelectItem key={s} value={s} disabled={isSystemStatus(s) && s !== d.status}>{statusLabel(s)}</SelectItem>)}</SelectContent>
          </Select>
        )}
        <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
      </div>
    </div>
  );

  if (readFailed) return <>{head}<FailedSource job={d} onClose={onClose} /></>;
  if (working) return <>{head}<div className="px-5 pb-6">{!d.error && <h3 className="mt-5 mb-2 text-[13.5px] font-semibold">Progress</h3>}<Progress job={d} onFix={() => undefined} />{d.error?.kind === 'unknown' && <FailureTail id={d.id} run={d.error.run} />}</div></>;

  const rounds = d.rounds.length;
  return (
    <>
      {head}
      <div className="flex flex-wrap gap-1.5 border-b px-5 py-2.5">
        <Button size="sm" variant="outline" asChild><a href={d.url} target="_blank" rel="noopener noreferrer">Open original post</a></Button>
        <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate({ id: d.id, kind: 'research' })}>Re-run research</Button>
        <Button size="sm" variant="outline" disabled={run.isPending} onClick={rescore}>Re-score</Button>
        <Button size="sm" variant="ghost" onClick={() => patch.mutate({ id: d.id, archived: true }, { onSuccess: onClose })}>Archive</Button>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setClosed(closed.size ? new Set() : new Set(SECTIONS))}>{closed.size ? 'Expand all' : 'Collapse all'}</Button>
      </div>
      <div className="px-5 pb-6">
        {(d.error || d.progress) && <div className="mt-3"><Progress job={d} onFix={() => undefined} />{d.error?.kind === 'unknown' && <FailureTail id={d.id} run={d.error.run} />}</div>}
        {d.stale && (
          <div className="mt-3 flex items-center gap-2 rounded-md bg-mid-soft px-3 py-2 text-[13px] text-mid">
            <span>{copy.staleProfile}</span>
            <Button size="sm" variant="outline" disabled={run.isPending} onClick={rescore}>Re-score</Button>
          </div>
        )}
        {(d.scoreDetail || d.unscored || d.noProfile) && (
          <Section title={d.scoreDetail ? `Why ${d.scoreDetail.score.toFixed(1)}` : d.unscored ? 'Score' : 'Why no score yet'} summary="strengths and gaps" {...sec('why')}><Why d={d} /></Section>
        )}
        <Section title="Interview rounds" summary={rounds ? plural(rounds, 'round') : 'none yet'} {...sec('rounds')}><Rounds d={d} /></Section>
        <Section title="Job description" {...sec('jd')}><Description d={d} /></Section>
        <Section title="Company" summary={companySummary(d)} {...sec('company')}><Company d={d} /></Section>
        <Section title="Timeline" {...sec('timeline')}><Timeline d={d} /></Section>
        <Section title="Notes" {...sec('notes')}><Notes id={d.id} initial={d.notes} /></Section>
      </div>
      {pending && (
        <OutcomeDialog
          job={d}
          preset="Rejected"
          onCancel={() => setPending(false)}
          onConfirm={(outcome: Outcome, note) => { setStatus.mutate({ id: d.id, status: 'done', outcome, ...(note && { note }) }); setPending(false); }}
        />
      )}
    </>
  );
}

export function DetailSheet({ id, onClose }: { id: number | null; onClose: () => void }) {
  const { data, isError } = useJob(id);
  return (
    <Sheet open={id != null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent showCloseButton={false} aria-describedby={undefined} className="gap-0 overflow-y-auto overscroll-contain p-0 data-[side=right]:w-full data-[side=right]:max-w-full data-[side=right]:sm:w-[600px] data-[side=right]:sm:max-w-[600px]">
        {data && data.id === id ? <Body key={data.id} d={data} onClose={onClose} /> : (
          <>
            <SheetTitle className="sr-only">Job detail</SheetTitle>
            <p className="p-5 text-sm text-muted-foreground">{isError ? "Couldn't load this job." : 'Loading'}</p>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
