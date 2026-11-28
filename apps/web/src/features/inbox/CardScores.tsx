import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { BREAKDOWN_KEYS, clearsLine, copy, effectiveScore, SCORE_LABEL, scoreCaption, type JobSummary, type RejectedEntry, type YourScores, type YourScoresPatch } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/api/client';
import { useJob, useMoveBack, useSetScores } from '@/api/hooks';
import { companyLabel } from '@/lib/format';
import { cn } from '@/lib/utils';
import { parseScore, rowName, ScoreBar, ScoreEditor } from '@/features/detail/Sections';
import { YoursBadge } from '@/features/shared/RatedBadge';

type Key = (typeof BREAKDOWN_KEYS)[number];
type Open = { key: Key; initial: string; text: string };
const f1 = (n: number) => n.toFixed(1);
const INERT = 'aria-disabled:pointer-events-none aria-disabled:opacity-50';

export interface CardScoresProps {
  job: JobSummary;
  entry: RejectedEntry;
  /** `JobsData.line`, the line the move back checks. */
  line: number;
  /** Cancel: the card closes the editor and focuses its Change scores. */
  onClose: () => void;
  /** The card's request gate: `moves` toasts with Undo and lets the card leave. Undefined when refused (one is out, or OK all). */
  send: (request: () => Promise<unknown>, moves: boolean) => Promise<unknown> | undefined;
  /** The card's buttons are inert (its request or OK all is out). */
  inert: boolean;
  /** The live overall while it is known, for the card's tile. */
  onScore: (s: { score: number | null; yours: boolean } | null) => void;
}

/** Change scores in a rejected card: item 4's rows on a draft, the live overall against the line, and one Save that moves the job back
 * when the draft clears the line, else saves the scores and keeps it here. */
export function CardScores({ job: j, entry, line, onClose, send, inert, onScore }: CardScoresProps) {
  const q = useJob(j.id);
  const qc = useQueryClient();
  const setScores = useSetScores(j.id, { silent: true });
  const moveBack = useMoveBack(j.id, { silent: true });
  // A criterion is a number; the overall may be null, Clear your overall (item 4's): the card only clears yours, it never sets one.
  const [draft, setDraft] = useState<YourScoresPatch>({});
  const [open, setOpen] = useState<Open | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows = useRef<HTMLDivElement>(null);
  // The button that takes focus once it is drawn: a row's value after its box closes, or the overall's other button after a clear or ↺.
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    if (!refocus.current) return;
    // Keep the mark until the button exists: the render that closes the box runs this effect once before the button is drawn.
    const el = rows.current?.querySelector<HTMLElement>(refocus.current);
    if (!el) return;
    el.focus();
    refocus.current = null;
  });

  const d = q.data;
  // The open box adds its text only once it is a valid change from what it opened with: an untouched box never makes the AI's value yours.
  const typed = open && open.text !== open.initial ? parseScore(open.text) : null;
  const pending: YourScoresPatch = open && typeof typed === 'number' ? { ...draft, [open.key]: typed } : draft;
  const bad = open != null && parseScore(open.text) === 'bad';
  const overall = d ? effectiveScore(d.scoreDetail, { ...d.yourScores, ...pending } as YourScores) : null; // a null overall is no overall
  const clears = !!overall && clearsLine(overall.score, line);
  const changed = Object.keys(pending).length > 0;
  // With nothing changed, Save still moves a job your saved scores already lift above the line (moved back, then Undo; or rated in the
  // panel while Done); below the line there is nothing to save.
  const canSave = !bad && (changed || clears);
  useEffect(() => { onScore(overall && { score: overall.score, yours: overall.yours }); }, [overall?.score, overall?.yours]); // eslint-disable-line react-hooks/exhaustive-deps -- the value, not the callback

  if (q.isError) return (
    <Frame j={j}>
      <p role="alert" className="text-[13px] text-lo">{copy.rejected.loadError} <Button size="sm" variant="outline" className="ml-1 h-7" onClick={() => void q.refetch()}>Retry</Button></p>
      <Foot onClose={onClose} />
    </Frame>
  );
  if (!d || !overall) return <Frame j={j}><Skeleton data-testid="scores-loading" className="h-32 w-full" /><Foot onClose={onClose} /></Frame>;

  const valueOf = (k: Key) => `[data-k="${k}"] [data-value]`;
  const close = (k: Key) => { refocus.current = valueOf(k); setOpen(null); };
  const save = () => {
    if (!canSave) return;
    const p = clears ? send(() => moveBack.mutateAsync({ eventId: entry.eventId, ...(changed && { scores: pending }) }), true) : send(() => setScores.mutateAsync(pending), false);
    if (!p) return;
    setError(null);
    // A move takes the card away (its focus goes to the next card's OK); a save closes the editor.
    p.then(onClose, (e: unknown) => {
      // A 409 says why (the line changed meanwhile); the list then refetches so the label reads the new line.
      const conflict = e instanceof ApiError && e.status === 409;
      setError(conflict ? e.message : copy.rejected.saveError);
      if (conflict) void qc.invalidateQueries({ queryKey: ['jobs'] });
    });
  };

  const row = (k: Key) => {
    const label = SCORE_LABEL[k];
    const raw = d.scoreDetail?.breakdown?.[k];
    const ai = raw == null ? null : Number(raw.toFixed(1));
    const mine = pending[k] ?? d.yourScores[k] ?? null;
    const shown = mine ?? ai;
    const { act, name } = rowName(label, mine, ai);
    const opener = (text: React.ReactNode) => (
      <button type="button" data-value aria-label={name} title={act} className="cursor-pointer rounded border border-dashed border-transparent px-1 hover:border-border"
        onClick={() => { const t = shown == null ? '' : String(shown); setOpen({ key: k, initial: t, text: t }); }}>{text}</button>
    );
    return (
      // Item 4's ScoreRow look on a draft: ScoreRow saves each Set at once, this row writes the draft.
      <li key={k} data-k={k} className="grid min-h-[26px] grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 text-[12.5px]">
        <span className="text-muted-foreground">{label}</span>
        <ScoreBar shown={shown} mine={mine} ai={ai} />
        {open?.key === k ? (
          <ScoreEditor label={`Your ${label} score`} value={shown} closeLabel="Close box" onText={(text) => setOpen({ ...open, text })}
            onClose={() => close(k)} onSet={(n) => { setDraft((m) => ({ ...m, [k]: n })); close(k); }} />
        ) : mine != null ? (
          <span className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
            {ai != null && <s title="AI's score" className="text-muted-foreground"><span className="sr-only">AI </span>{f1(ai)}</s>}
            {opener(<b>{mine}</b>)}
            <YoursBadge>{copy.yours.badge}</YoursBadge>
            {draft[k] != null && <Button size="sm" variant="ghost" className="size-6 p-0 text-muted-foreground" aria-label={`Reset ${label}`}
              onClick={() => { setDraft(({ [k]: _, ...m }) => m); refocus.current = valueOf(k); }}><RotateCcw className="size-3.5" /></Button>}
          </span>
        ) : <span className="text-right tabular-nums">{opener(ai != null ? f1(ai) : <span className="text-muted-foreground">rate</span>)}</span>}
      </li>
    );
  };

  const shown = overall.score == null ? '-' : f1(overall.score);
  const saved = d.yourScores.overall;
  const cleared = draft.overall === null;
  const clearOverall = (on: boolean) => {
    setDraft(({ overall: _, ...m }) => (on ? { ...m, overall: null } : m));
    refocus.current = on ? '[data-overall] [data-reset]' : '[data-overall] [data-clear]';
  };
  return (
    <Frame j={j}>
      <div ref={rows}>
        {saved != null && (
          // Your overall wins over the criteria, so the card offers item 4's Clear your overall; ↺ puts it back.
          <div data-overall data-testid="card-overall" className="my-2 flex items-center gap-1.5 text-[12.5px]">
            <span className="text-muted-foreground">Overall</span>
            {cleared ? (
              <>
                <s title="Your overall, cleared" className="text-muted-foreground">{saved}</s>
                <Button data-reset size="sm" variant="ghost" className="size-6 p-0 text-muted-foreground" aria-label="Reset Overall" onClick={() => clearOverall(false)}><RotateCcw className="size-3.5" /></Button>
              </>
            ) : (
              <>
                <b>{saved}</b>
                <YoursBadge>{copy.yours.badge}</YoursBadge>
                <Button data-clear size="sm" variant="link" className="h-auto p-0 text-[12.5px]" onClick={() => clearOverall(true)}>{copy.yours.clearOverall}</Button>
              </>
            )}
          </div>
        )}
        <ul aria-label="Fit breakdown" className="my-2 grid gap-1.5">{BREAKDOWN_KEYS.map(row)}</ul>
      </div>
      <div data-testid="callout" className={cn('mt-3 rounded-md px-3 py-2 text-[13px]', clears ? 'bg-hi-soft text-hi' : 'bg-muted')}>
        {/* Announced as the draft changes; the caption stays out, so it is not re-read on every keystroke. */}
        <span role="status">{clears ? copy.rejected.clears(shown, line) : copy.rejected.stays(shown, line)}</span>
        <span className="block text-xs">{scoreCaption(overall)}</span>
      </div>
      {error && <p role="alert" className="mt-2 rounded-md bg-lo-soft px-3 py-2 text-[13px] text-lo">{error}</p>}
      <Foot onClose={onClose}>
        <Button size="sm" aria-disabled={inert || !canSave || undefined} className={INERT} onClick={save}>{clears ? copy.rejected.saveMove : copy.rejected.saveStay}</Button>
      </Foot>
    </Frame>
  );
}

// stopPropagation: a click in the editor is not a click on the card, which opens the job.
const Frame = ({ j, children }: { j: JobSummary; children: React.ReactNode }) => (
  <div className="col-span-full mx-3 mb-3 cursor-default rounded-lg border bg-card p-3" onClick={(e) => e.stopPropagation()}>
    <b className="text-[14px]">{copy.rejected.editTitle(companyLabel(j))}</b>
    <p className="mb-1.5 mt-0.5 text-xs text-muted-foreground">{copy.rejected.editHint}</p>
    {children}
  </div>
);

const Foot = ({ onClose, children }: { onClose: () => void; children?: React.ReactNode }) => (
  <div className="mt-3 flex justify-end gap-2">
    <Button size="sm" variant="outline" onClick={onClose}>{copy.rejected.cancel}</Button>
    {children}
  </div>
);
