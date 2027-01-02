import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { type FolderFact, type JobResumeView } from '@jh/shared';
import { useAnswerFact, useLookInFolders } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { shortDateYear } from '@/lib/format';
import { useJustChanged, useOwnRedraw } from '@/lib/too-soon';
import { ACT } from './LineEditor';
import { conflict, notSaved } from './review-source';

export const BOX = 'mb-3 grid justify-items-start gap-2 rounded-xl border px-3 py-2.5 wrap-anywhere';
const spin = <span aria-hidden className="mr-2 inline-block size-4 flex-none animate-spin rounded-full border-2 border-current border-t-transparent align-[-2px]" />;
const why = (e: Error) => <p role="alert" className="text-destructive">{conflict(e) ? e.message : notSaved(e)}</p>;

export const openFacts = (view: JobResumeView | undefined) => view?.review?.draft?.folders?.items.filter((f) => !f.answer).length ?? 0;

type Held = (e: MouseEvent) => boolean;

function Fact({ jobId, f, job, held, pressed, onAnswered }: { jobId: number; f: FolderFact; job: string; held: Held; pressed: () => void; onAnswered: () => void }) {
  const row = useRef<HTMLLIElement>(null);
  const put = useAnswerFact(jobId);
  // Shown while it is out; refused, the row is as it was.
  const out = put.isPending ? put.variables.answer : undefined;
  const answer = out === undefined ? f.answer : out ?? f.answer;
  const press = (to: FolderFact['answer']) => (e: MouseEvent) => {
    if (put.isPending || held(e)) return;
    pressed();
    // The pressed button goes: the focus stays on this fact.
    row.current!.focus({ preventScroll: true });
    put.mutate({ fact: f.id, answer: to }, { onSuccess: onAnswered });
  };
  return (
    <li ref={row} tabIndex={-1} className="grid justify-items-start gap-1 border-t pt-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {job && <span className="font-semibold">{job}</span>}
      <span>{f.text}</span>
      <span className="text-muted-foreground">The post asks for {f.asks}</span>
      <span className="text-muted-foreground">From: {f.file.title}<br />{f.file.folder}{f.file.day && `, ${shortDateYear(`${f.file.day}T12:00:00`)}`}</span>
      {answer ? (
        <div className="flex min-h-9 flex-wrap items-center gap-x-3 compact:min-h-11">
          <span role="status">{out === 'yes' ? 'In My career. Adding it to this resume...' : answer === 'yes' ? 'In My career and on this resume' : 'Left out'}</span>
          {!put.isPending && <Button variant="link" className="h-auto px-0 py-0 underline compact:min-h-11 compact:min-w-11" aria-label={`Undo: ${f.text}`} onClick={press(null)}>Undo</Button>}
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className={ACT} onClick={press('yes')}>Yes, I did this</Button>
          <Button variant="outline" className={ACT} onClick={press('no')}>Leave it out</Button>
        </div>
      )}
      {put.error && why(put.error)}
    </li>
  );
}

/** Backlog 300: what the context folders hold for this job that My career does not, first in the notes. */
export function FoundFacts({ jobId, view, onAnswered }: { jobId: number; view: JobResumeView; onAnswered: () => void }) {
  const look = useLookInFolders(jobId, 'look');
  const stop = useLookInFolders(jobId, 'stop');
  const result = view.review?.draft?.folders;
  const items = result?.items ?? [];
  // A press that lands on what has just been drawn, by the person's own press or by itself, was aimed at something else.
  const changed = useJustChanged(`${!!view.looking} ${items.map((f) => `${f.id}:${f.answer}`).join()}`);
  const [redrawn, own] = useOwnRedraw();
  const held: Held = (e) => changed(e) || own(e);

  const box = useRef<HTMLDivElement>(null);
  const [inside, setInside] = useState(false);
  // "Stop" goes when the look ends by itself: the focus it had stays in the box.
  useLayoutEffect(() => { if (inside && document.activeElement === document.body) box.current?.focus({ preventScroll: true }); }, [view.looking]);

  if (!view.review?.draft || (!items.length && !view.folders)) return null;
  const press = (write: typeof look, label: string, className: string = ACT) => (
    <Button variant="outline" className={className} onClick={(e) => {
      if (write.isPending || held(e)) return;
      redrawn();
      box.current!.focus({ preventScroll: true });
      write.mutate();
    }}>{label}</Button>
  );
  const name = (id: string) => { const j = view.review!.jobs.find((x) => x.id === id); return [j?.title, j?.employer].filter(Boolean).join(', '); };
  const open = openFacts(view);
  const failed = look.error ?? stop.error;
  return (
    <div ref={box} tabIndex={-1} data-found className="outline-none" onFocus={() => setInside(true)} onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setInside(false); }}>
      {view.looking ? (
        <div className={BOX}>
          <p role="status" className="font-semibold">{spin}Looking in your context folders</p>
          <p className="text-muted-foreground">You can go on reviewing</p>
          {press(stop, 'Stop')}
        </div>
      ) : items.length ? null : result?.state === 'failed' ? (
        <div className={BOX}>
          <p role="alert" className="font-semibold">Couldn&apos;t read your context folders</p>
          <p>The resume was made without them.</p>
          {press(look, 'Try again')}
        </div>
      ) : result?.state === 'stopped' ? (
        <div className={BOX}>
          <p role="status">Stopped looking in your files.</p>
          {press(look, 'Look again')}
        </div>
      ) : result ? <p className="mb-3 text-muted-foreground">Nothing new for this job in your context folders.</p>
        : <div className="mb-3">{press(look, 'Look in my context folders', `${ACT} h-auto whitespace-normal`)}</div>}
      {items.length > 0 && (
        <div className={BOX}>
          <div>
            <h3 className="text-base font-semibold">In your files, not in My career</h3>
            <p className="text-muted-foreground">{open ? 'Yes adds it to My career and to this resume.' : 'All answered.'}</p>
          </div>
          <ul aria-label="Facts from your files" className="grid w-full gap-2">
            {items.map((f) => <Fact key={f.id} jobId={jobId} f={f} job={name(f.job)} held={held} pressed={redrawn} onAnswered={onAnswered} />)}
          </ul>
        </div>
      )}
      {failed && why(failed)}
    </div>
  );
}
