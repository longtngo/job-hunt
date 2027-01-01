import { useRef, useState } from 'react';
import type { ReportSkillsStatus } from '@jh/shared';
import { useFoundSkills, useReadReports, useReportFolder, useReportSkills, useStopReports } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { shortDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { CONTROL } from './SettingRow';
import { SourceBox, StopButton, useBoxPress, usePicked, WRAPS } from './skill-parts';

const nf = (n: number) => n.toLocaleString('en-US');
/** What the AI's share of a reading takes. */
const about = (minutes: number) => {
  if (minutes < 20) return 'a few minutes';
  if (minutes < 45) return 'about half an hour';
  const hours = Math.round(minutes / 60);
  return hours <= 1 ? 'about an hour' : `about ${hours} hours`;
};
const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
const LABEL = { idle: 'Read my folders', stopped: 'Go on', failed: 'Try again', done: 'Read new files' };
const TITLE = { idle: 'Find more skills in your context folders', running: 'Reading your context folders', stopped: 'You stopped reading your context folders', failed: 'Your context folders could not be read', done: 'Your context folders are read' };

const Lost = ({ retry }: { retry: () => void }) => (
  <div role="alert" className="mt-2.5 flex flex-wrap items-center gap-3 rounded-lg border px-3.5 py-2.5 text-sm">
    <p>Couldn&apos;t load your context folders.</p>
    <Button type="button" variant="outline" className={CONTROL} onClick={retry}>Try again</Button>
  </div>
);

function Folders({ folders }: { folders: ReportSkillsStatus['folders'] }) {
  const put = useReportFolder();
  const [picked, pick] = usePicked<boolean>();
  return (
    <div role="group" aria-label="Folders to read" className="min-w-0 basis-full border-t pt-2.5">
      <p className="text-muted-foreground">Folders to read. Skills already found stay.</p>
      <div className="mt-1.5 grid max-h-75 grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-x-6 gap-y-0.5 overflow-auto">
        {folders.map((f) => (
          <label key={f.key} className="flex min-h-9 items-center gap-2 compact:min-h-11">
            <input type="checkbox" className="size-4.5 shrink-0 accent-primary" checked={picked.get(f.key) ?? f.on}
              onChange={(e) => pick(f.key, e.target.checked, put.mutateAsync({ key: f.key, on: e.target.checked }).catch(() => undefined))} />
            <span className="min-w-0 flex-1 wrap-anywhere">{f.name}</span>
            <span className="text-muted-foreground">{nf(f.files)}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

/** The box under the resume's: what the linked reports hold, and reading them. Not there with no context folder linked. */
export function ReportBox() {
  const status = useReportSkills();
  const found = useFoundSkills();
  const read = useReadReports();
  const stop = useStopReports();
  const [choosing, setChoosing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const press = useBoxPress(box);
  const s = status.data;
  if (!s) return s === undefined && status.isError ? <Lost retry={() => void status.refetch()} /> : null;
  const running = s.state === 'running';
  const open = choosing && !running;
  const cost = s.needAi > 0 && `${nf(s.needAi)} ${s.needAi === 1 ? 'needs' : 'need'} AI, which uses your plan: ${about(s.minutes)}.`;
  const kept = `${nf(s.read)} of ${nf(s.total)} are read and kept.`;
  const left = s.folders.filter((f) => !f.on).length;
  const files = (n: number, word = '') => `${nf(n)} ${word}${n === 1 ? 'file' : 'files'}`;
  // With nothing to read the server refuses a read.
  const readable = !running && (s.fresh > 0 || s.needAi > 0 || s.failed > 0);
  const none = s.folders.every((f) => !f.on);
  // A read that broke or was stopped with nothing left is a finished one. With no folder ticked nothing is known to be left.
  const state = (s.state === 'failed' || s.state === 'stopped') && !readable && !none ? 'done' : s.state;
  const start = (detail?: number) => { setChoosing(false); press(read, detail); };

  const readButton = () => {
    if (!readable) return null;
    // With nothing new, a finished read has only its failed reports to try.
    const label = state === 'done' && !s.fresh ? LABEL.failed : LABEL[state as keyof typeof LABEL];
    const className = cn(CONTROL, WRAPS);
    // Keyed by its words: an armed button is never carried into another state.
    return s.needAi > 0
      ? <ConfirmButton key={label} size="default" data-next className={className} label={label} onConfirm={() => start()} />
      : <Button type="button" variant="outline" data-next className={className} onClick={(e) => start(e.detail)}>{label}</Button>;
  };

  const lines = () => {
    if (none) return ['No folder is chosen.'];
    switch (state) {
      case 'idle': {
        const first = `${files(s.total)}.${left ? ` ${left === 1 ? '1 folder' : `${left} folders`} left out.` : ''}`;
        return [first, readable && (cost || 'They name their own skills: no AI needed.')];
      }
      case 'running': return [];
      case 'failed': return [s.error && sentence(s.error), kept, cost];
      case 'stopped': return [kept, cost];
      case 'done': return [
        [s.readAt && `Read ${shortDate(s.readAt)}.`, found.data?.length === 0 && 'No new skills found.', s.fresh ? `${files(s.fresh, 'new ')} since.` : `No new files${s.readAt ? ' since' : ''}.`].filter(Boolean).join(' '),
        s.failed > 0 && `${files(s.failed)} could not be read.`,
        cost,
      ];
    }
  };

  return (
    <>
      <SourceBox ref={box} busy={running} words={<>
          <p className={cn(state === 'failed' && 'font-semibold text-mid')}>{TITLE[state]}</p>
          {running && <p role="status" className="text-muted-foreground">{nf(s.read)} of {nf(s.total)}. You can leave this page.</p>}
          {lines().map((line) => line && <p key={line} className="text-muted-foreground">{line}</p>)}
        </>}>
        {running && <StopButton type="button" variant="outline" data-next className={cn(CONTROL, WRAPS)} onClick={(e) => press(stop, e.detail)}>Stop</StopButton>}
        {!running && (
          <div className="flex flex-wrap gap-2 empty:hidden">
            <Button type="button" variant="outline" className={cn(CONTROL, WRAPS)} aria-expanded={open} onClick={() => setChoosing(!open)}>Choose folders</Button>
            {readButton()}
          </div>
        )}
        {open && <Folders folders={s.folders} />}
      </SourceBox>
      {found.isError && !found.data && <Lost retry={() => void found.refetch()} />}
    </>
  );
}
