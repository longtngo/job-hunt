import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { BREAKDOWN_KEYS, clearsLine, copy, effectiveScore, SCORE_LABEL, scoreCaption, type JobSummary, type RejectedEntry, type YourScores, type YourScoresPatch } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/api/client';
import { useJob, useLostSave, useMoveBack, useSetScores } from '@/api/hooks';
import { companyLabel } from '@/lib/format';
import { cn } from '@/lib/utils';
import { parseScore, ScoreEditor, ScoreRowLook } from '@/features/detail/Sections';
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
  /** The draft, held by the card (`useCardDraft`) so its tile reads the live overall in the same render. */
  ed: CardDraft;
}

export type CardDraft = ReturnType<typeof useCardDraft>;
/** The editor's draft and open box, and the live overall they make; `id` null while the editor is shut (nothing loads). */
export function useCardDraft(id: number | null) {
  const q = useJob(id);
  // A criterion is a number; the overall may be null, Clear your overall (as in the detail panel): the card only clears yours, it never sets one.
  const [draft, setDraft] = useState<YourScoresPatch>({});
  const [open, setOpen] = useState<Open | null>(null);
  const d = q.data;
  // The open box adds its text only once it is a valid change from what it opened with: an untouched box never makes the AI's value yours.
  const typed = open && open.text !== open.initial ? parseScore(open.text) : null;
  // A value equal to the AI's is no rating (as Set does): typed and saved with the box still open, it clears yours, or adds nothing.
  const aiOf = (k: Key) => { const r = d?.scoreDetail?.breakdown?.[k]; return r == null ? null : Number(r.toFixed(1)); };
  const withTyped = (k: Key, n: number): YourScoresPatch => {
    const { [k]: _, ...rest } = draft;
    return n !== aiOf(k) ? { ...rest, [k]: n } : d?.yourScores[k] == null ? rest : { ...rest, [k]: null };
  };
  const pending: YourScoresPatch = open && typeof typed === 'number' ? withTyped(open.key, typed) : draft;
  const bad = open != null && parseScore(open.text) === 'bad';
  const overall = d ? effectiveScore(d.scoreDetail, { ...d.yourScores, ...pending } as YourScores) : null; // a null overall is no overall
  const reset = () => { setDraft({}); setOpen(null); };
  return { q, draft, setDraft, open, setOpen, pending, bad, overall, reset };
}

/** Change scores in a rejected card: the detail panel's score rows on a draft, the live overall against the line, and one Save that moves the job back
 * when the draft clears the line, else saves the scores and keeps it here. */
export function CardScores({ job: j, entry, line, onClose, send, inert, ed }: CardScoresProps) {
  const { q, draft, setDraft, open, setOpen, pending, bad, overall } = ed;
  const qc = useQueryClient();
  const setScores = useSetScores(j.id, { silent: true });
  const moveBack = useMoveBack(j.id, { silent: true });
  const track = useLostSave();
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
  const clears = !!overall && clearsLine(overall.score, line);
  const changed = Object.keys(pending).length > 0;
  // With nothing changed, Save still moves a job your saved scores already lift above the line (moved back, then Undo; or rated in the
  // panel while Done); below the line there is nothing to save.
  const canSave = !bad && (changed || clears);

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
    // The error shows in this editor while it is open; Cancel, or the Inbox going, takes it away, and then a toast says so.
    const s = track(`card-scores-${j.id}`, copy.rejected.saveLost(companyLabel(j)));
    // A move takes the card away (its focus goes to the next card's OK); a save closes the editor.
    p.then(() => { if (s.alive()) onClose(); }, (e: unknown) => {
      // A 409 says why (the line changed meanwhile); the list then refetches so the label reads the new line.
      const conflict = e instanceof ApiError && e.status === 409;
      setError(conflict ? e.message : copy.rejected.saveError); // a no-op once the editor is gone
      if (conflict) void qc.invalidateQueries({ queryKey: ['jobs'] });
      s.failed();
    });
  };

  const row = (k: Key) => {
    const label = SCORE_LABEL[k];
    const raw = d.scoreDetail?.breakdown?.[k];
    const ai = raw == null ? null : Number(raw.toFixed(1));
    const mine = k in pending ? pending[k] ?? null : d.yourScores[k] ?? null; // a null in the draft clears a saved rating
    const shown = mine ?? ai;
    const drop = () => { setDraft(({ [k]: _, ...m }) => m); refocus.current = valueOf(k); };
    // The detail panel's row on a draft: there each Set saves at once, here it writes the draft, and ↺ drops this card's change.
    return (
      <ScoreRowLook key={k} label={label} ai={ai} mine={mine} li={{ 'data-k': k } as React.ComponentProps<'li'>}
        onOpen={() => { const t = shown == null ? '' : String(shown); setOpen({ key: k, initial: t, text: t }); }}
        reset={k in draft ? drop : null}
        undo={draft[k] === null ? drop : null}
        resetTitle={d.yourScores[k] != null ? `Back to your saved ${label}` : `Back to the AI's ${label}`}
        editor={open?.key === k ? <ScoreEditor label={`Your ${label} score`} value={shown} closeLabel="Close box" onText={(text) => setOpen({ ...open, text })}
          onClose={() => close(k)} onSet={(n) => { setDraft(({ [k]: _, ...m }) => (n !== ai ? { ...m, [k]: n } : d.yourScores[k] == null ? m : { ...m, [k]: null })); close(k); }} /> : null} />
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
          // Your overall wins over the criteria, so the card offers the detail panel's Clear your overall; ↺ puts it back.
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
        <ul aria-label="Fit breakdown" className="my-2 grid grid-cols-[64px_minmax(0,1fr)_auto] gap-x-2 gap-y-1.5">{BREAKDOWN_KEYS.map(row)}</ul>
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
