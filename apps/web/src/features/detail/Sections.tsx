import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, MessageSquare, Pencil, RotateCcw, X } from 'lucide-react';
import { columnLabel, statusLabel } from '@/features/shared/MetaLine';
import { YoursBadge } from '@/features/shared/RatedBadge';
import { tier } from '@/features/shared/ScoreTile';
import { BREAKDOWN_KEYS, chipHits, copy, DEFAULT_WEIGHTS, effectiveScore, nets, RESEARCH_TTL_DAYS, SCORE_LABEL, scoreCaption, type BreakdownKey, type Client, type JobDetail, type JobRef, type ScoreKey, type YourScores, type YourScoresPatch } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useLostSave, usePatchJob, usePendingScores, useRun, useSetNote, useSetScores } from '@/api/hooks';
import { jobInSentence, shortDate, siteName } from '@/lib/format';
import { cn } from '@/lib/utils';
import { focusLost } from '@/lib/return-focus';
import { inputRefused } from '@/api/client';
import { Insights, InsightsSkeleton, WebLink } from './Insights';
import { LearnedLine } from './LearnedLine';

export const SECTIONS = ['history', 'why', 'rounds', 'jd', 'company', 'timeline', 'notes'] as const;
export type SectionKey = (typeof SECTIONS)[number];

export function Section({ title, badge, summary, closed, onToggle, children }: { title: string; /** Beside the title, outside its text. */ badge?: React.ReactNode; summary?: string; closed: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <Collapsible open={!closed} onOpenChange={onToggle} className="border-b">
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 pt-3.5 pb-2.5 text-sm font-semibold">
        <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
        <span data-testid="section-title" className="min-w-0 [overflow-wrap:anywhere] text-left">{title}</span>
        {badge}
        <span title={summary} className="min-w-0 flex-1 basis-0 truncate text-right text-xs font-normal text-muted-foreground">{summary}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="pb-4">{children}</CollapsibleContent>
    </Collapsible>
  );
}

// An empty list shows no heading: a bare "Gaps" reads as gaps left out.
const List = ({ title, items }: { title: string; items: string[] }) => !!items.length && (
  <div><b className="text-xs">{title}</b><ul className="my-1 list-disc pl-[18px]">{items.map((x) => <li key={x}>{x}</li>)}</ul></div>
);

// The bar's fill: the band colour the score tile uses, as CSS variables so the bar paints its own background. Read by ScoreBar's
// render and by its drag paint, so the edge and the colour can never disagree between the two.
const FILL = { hi: 'var(--hi)', mid: 'var(--mid)', lo: 'var(--lo)' } as const;
const barFill = (v: number) => `linear-gradient(to right, ${FILL[tier(v)]} ${Math.round(v * 10)}%, transparent ${Math.round(v * 10)}%)`;
const f1 = (n: number) => n.toFixed(1);

/** The AI's overall the box strikes beside yours: its weighted average of its own criteria under the job's weights, with nothing of
 * yours in it. A job whose run has no breakdown has no criteria to average, so this is the AI's own score; one with no AI score is
 * null. Read here and by `showsAbove` so the strike and the alert can never name different numbers. */
const aiAvgOf = (d: JobDetail) => effectiveScore(d.scoreDetail, {}, d.scoreWeights ?? DEFAULT_WEIGHTS).score;

/** One criterion's note — the row's fifth column: its own mutation, its own copy and its own lost sibling, saved on its own
 * whether the scores are locked or being edited. The row unmounts when the sheet closes or Why collapses, and then a toast must
 * say the note failed. */
function useNoteSave(d: JobDetail, k: BreakdownKey) {
  const m = useSetNote(d.id);
  const track = useLostSave();
  const label = SCORE_LABEL[k];
  // An absent field is none: `JobDetail` is fetched with no zod parse, so a mock or a captured body without it is undefined.
  const stored = d.yourNotes?.[k] ?? '';
  const has = stored !== '';
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const toggle = useRef<HTMLButtonElement>(null);
  const errId = useId();
  // The text the last send carried, '' until one is made. Escape closes the line but leaves the failure showing, and the editor is
  // gone by then, so reopening brings back what failed rather than the stored note - ui-spec: the note's text kept. A failed clear
  // is the same case: it carries `''`, and `m.isError` is what reopens it empty. `m.isError` also keeps a successful whitespace
  // clear right: a whitespace-only note is stored as NULL, so after it `stored` is "" and the last send was
  // "   ", and showing `stored` is right there, not the whitespace. Set on every send, unchanged included.
  const tried = useRef('');
  // Only a changed text is sent, so opening the line and closing it again writes nothing and cannot clear a stored note. A failure
  // keeps the line open with its text: "Enter again" retries it, and the error shows under it (design §9).
  const send = (t: string): Promise<boolean> => {
    tried.current = t;
    if (t === stored) return Promise.resolve(true); // nothing changed: nothing to send, and the line may close
    const lost = track(`note-${d.id}-${k}`, copy.yours.lostNoteError(label, jobInSentence(d)));
    // mutateAsync: the row can be gone before it settles (panel closed, Why collapsed), and then a toast must say it failed.
    return m.mutateAsync({ note: { [k]: t } }).then(() => true, () => { lost.failed(); return false; });
  };
  // `back`: Enter closes the line under the keyboard, so focus goes to the toggle that opened it (as KnowClient gives it back to its
  // opener); pressing the toggle leaves focus on it, and a blur left focus wherever the user went.
  const shut = (t: string, back = false) => { void send(t).then((ok) => { if (!ok) return; setOpen(false); if (back) toggle.current?.focus(); }); };
  const line = open || m.isPending || m.isError ? (
    <>
      {open && (
        // Enter (without Shift) saves the line; a textarea never submits the form on Enter (the browser inserts a newline), so the
        // keydown carries it through the same path onSubmit runs, focus back to the toggle. Shift+Enter keeps its newline. Escape
        // cancels the line only, as the panel's other inline boxes do (data-own-escape). A composing Enter is the IME candidate being
        // confirmed, not a save, so it is guarded exactly as the chat input's is (chat/SideChat.tsx); Escape stays unguarded.
        <form data-own-escape onSubmit={(e) => { e.preventDefault(); shut(text, true); }} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); toggle.current?.focus(); } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); shut(text, true); } }}>
          <Textarea aria-label={`Note on ${label}`} aria-invalid={inputRefused(m.error) || undefined} aria-describedby={m.isError ? errId : undefined} placeholder="Optional note: why this score" autoFocus rows={1} className="min-h-8 py-1 text-[12.5px]" value={text} onChange={(e) => setText(e.target.value)} />
        </form>
      )}
      {m.isPending && <p role="status" className="text-xs text-muted-foreground">{copy.yours.noteSaving(label)}</p>}
      {m.isError && <p id={errId} role="alert" className="rounded-md bg-lo-soft px-3 py-2 text-[13px] text-lo">{copy.yours.noteError(label)}</p>}
    </>
  ) : null;
  return {
    // The icon's fill is the only signal that a note exists; the name says which of the two the row is in.
    toggle: (
      <Button ref={toggle} size="sm" variant="ghost" className="size-6 p-0 text-muted-foreground" aria-expanded={open}
        aria-label={has ? `Edit your note on ${label}` : `Add a note on ${label}`}
        onClick={() => { if (open) shut(text); else { setText(m.isError ? tried.current : stored); setOpen(true); } }}>
        <MessageSquare className="size-3.5" fill={has ? 'currentColor' : 'none'} stroke={has ? 'none' : 'currentColor'} />
      </Button>
    ),
    line,
    // Leaving the row saves the note; focus moving inside it (to the toggle) does not, so pressing the toggle is the one send.
    blur: (e: React.FocusEvent) => { if (open && !(e.relatedTarget && e.currentTarget.contains(e.relatedTarget))) shut(text); },
  };
}

const NO_SCORE = 'no score yet';

/** A criterion row's bar's accessible name: the number alone does not say which criterion, whose score or what a drag does.
 * `before`: the AI's own value, when learned preferences moved it to `ai`. */
export function rowName(label: string, mine: number | null, ai: number | null, before: number | null = null, empty = NO_SCORE): string {
  const act = mine != null ? `Change your ${label} score` : ai != null ? `Set your own ${label} score` : `Rate ${label} yourself`;
  const aiText = ai != null && `AI ${f1(ai)}${before != null ? `, adjusted from ${f1(before)} by your ratings` : ''}`;
  return `${label}: ${mine != null ? `yours ${f1(mine)}${ai != null ? `, AI ${f1(ai)}` : ''}` : aiText || empty}. ${act}`;
}

/** A criterion row's bar while it is being edited: the control that sets the rating, a whole number 0-10, its fill band-coloured up to the shown value.
 * The platform's range input is the slider, so dragging it, clicking it and the arrow keys on it all move the value and `role=slider`
 * is in the accessibility tree without ARIA of our own, bar `aria-valuetext`: the step rounds an AI's 6.9 to 7, so the slider
 * says the cell's number, or `empty` when there is none. A criterion the AI never stated keeps an empty bar at 0, still draggable.
 * `onSet` listens on the native `change`, not React's `onChange`: React registers onChange for the `input` event, which one drag
 * fires once per step (measured in chromium), while `change` fires exactly once per gesture for drag, click and arrow key
 * (measured). React's `onChange` stays for what follows the pointer on every `input` event, with no state: the fill and the
 * `aria-valuetext`.
 * The input is uncontrolled (`defaultValue`, synced by the effect below): React reverts a `value` prop that has no `onChange`
 * ("read-only field"), and the revert lands before this listener reads it - measured: controlled, chromium fires no `change`
 * when the value snaps back to the gesture's start, and an arrow key's `change` carried the reverted value. The sync writes
 * `shown` into the node whenever `shown` moves from outside the gesture (↺, Back to the AI's scores, a refetch landing), and
 * that render repaints the fill from `shown` too. */
export function ScoreBar({ shown, empty = NO_SCORE, name, onSet, knob = false, inert = false }: { shown: number | null; /** What the slider says with no score: the row's word. */ empty?: string; name: string; onSet: (n: number) => void; /** A visible round thumb (the detail panel's Edit). */ knob?: boolean; /** Takes no pointer or key while a save is out (focus is on the check button then). */ inert?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const text = shown == null ? empty : f1(shown);
  // The latest of each, for listeners bound once: re-binding them on a render mid-gesture would forget where the finger went down.
  const set = useRef(onSet);
  const now = useRef(shown);
  set.current = onSet;
  now.current = shown;
  const said = useRef(text);
  said.current = text;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // A finger that starts a scroll on the bar has already moved it, so the bar is put back to what it showed. Where the page scrolls,
    // the browser says so with pointercancel. Where it cannot (the panel at its top, or too short to scroll) there is none, only a
    // pointerup far down or up from the pointerdown, followed by `change` (measured in chromium). Chromium sends no `change` once the
    // value is restored; `dropped` guards a browser that would.
    let from = { x: 0, y: 0 };
    let dropped = false;
    // The fill and the spoken number back to what `shown` says. A drag out and back to where it began ends with no `change`
    // (measured in chromium), so every pointerup does this; a real rating's `change` comes after pointerup, and React then writes both.
    const repaint = () => {
      el.style.backgroundImage = now.current == null ? '' : barFill(now.current);
      el.setAttribute('aria-valuetext', said.current);
    };
    const restore = () => {
      dropped = true;
      el.value = String(now.current ?? 0);
      repaint();
    };
    const on = {
      pointerdown: (e: PointerEvent) => { from = { x: e.clientX, y: e.clientY }; },
      pointercancel: restore,
      pointerup: (e: PointerEvent) => {
        const dy = Math.abs(e.clientY - from.y);
        if (e.pointerType === 'touch' && dy > 10 && dy > Math.abs(e.clientX - from.x)) restore();
        else repaint();
      },
      input: () => { dropped = false; }, // any later adjustment (a drag, a key, a screen reader) comes as `input` first
      change: () => { if (!dropped) set.current(Number(el.value)); },
    };
    for (const [type, h] of Object.entries(on)) el.addEventListener(type, h as EventListener);
    return () => { for (const [type, h] of Object.entries(on)) el.removeEventListener(type, h as EventListener); };
  }, []);
  // External updates land on the uncontrolled node: ↺ and Back to the AI's scores move `shown`.
  useEffect(() => {
    const el = ref.current;
    if (el && el.value !== String(shown ?? 0)) el.value = String(shown ?? 0);
  }, [shown]);
  return (
    <input ref={ref} type="range" data-testid="bar" min={0} max={10} step={1} defaultValue={shown ?? 0} aria-label={name} aria-valuetext={text} inert={inert} className={cn('score-bar', knob && 'score-knob')}
      onChange={(e) => { // the paint and the spoken number of a gesture in progress: no state
        const n = Number(e.currentTarget.value);
        e.currentTarget.style.backgroundImage = barFill(n);
        e.currentTarget.setAttribute('aria-valuetext', f1(n));
      }}
      style={shown == null ? undefined : { backgroundImage: barFill(shown) }} />
  );
}

/** A criterion row as drawn, shared by the detail panel (five columns) and the rejected card (three); both write a draft. `cols`
 * drives both the row's span and which cells it emits: the panel gives every element type a column of its own, the card keeps
 * today's packed value cell. Without `onSet` the row is locked: its bar is a picture. `reset` offers ↺. */
export function ScoreRowLook({ label, ai, mine, before = null, cols = 3, onSet, busy = false, reset, undo, resetTitle = `Back to the AI's ${label}`, li, empty, note, noteToggle, noteLine }: {
  label: string; ai: number | null; mine: number | null; before?: number | null; /** 3: name, bar, the packed value (the card). 5: name, bar, the AI's rate, your rating, the note toggle (the panel). */ cols?: 3 | 5;
  onSet?: (n: number) => void; /** A save is out: the bar and ↺ take nothing. */ busy?: boolean;
  reset?: (() => void) | null; /** On a row showing the AI's value: puts back what a draft cleared (the card's). */ undo?: (() => void) | null; resetTitle?: string; li?: React.ComponentProps<'li'>;
  /** What the AI's column reads on a row the AI gave nothing for, and a small line under it: see `rowExtras`. */ empty?: string; note?: React.ReactNode;
  /** The user's own note (the panel's fifth column only, from `useNoteSave`): the toggle, and the line under the row its editor and
   * its save's status or alert draw. It is not `note` above, which is `rowExtras`' own supplementary line. */ noteToggle?: React.ReactNode; noteLine?: React.ReactNode;
}) {
  const shown = mine ?? ai;
  const name = rowName(label, mine, ai, before, empty);
  // ↺ skips a double click's second click (detail 2): it lands on what the first put there, the next row's ↺.
  // The panel's ↺ goes away as it drops the rating, so focus moves to the row's bar first (the card refocuses its own).
  const resetBtn = (on: () => void) => <Button size="sm" variant="ghost" className="size-6 p-0 text-muted-foreground" title={resetTitle} aria-label={`Reset ${label}`} onClick={(e) => { if (e.detail >= 2) return; if (cols === 5) e.currentTarget.closest('li')?.querySelector('input')?.focus(); on(); }}><RotateCcw className="size-3.5" /></Button>;
  // The AI's rate: struck once the criterion is rated, else the value it gave, else what stands in for a number on this row.
  const aiCol = ai == null
    ? <span className={cn('text-muted-foreground', empty && 'italic')}>{empty ?? '–'}</span>
    : mine != null
      ? <s title="AI's score" className="text-muted-foreground"><span className="sr-only">AI </span>{f1(ai)}</s>
      : <>{before != null && <s className="text-muted-foreground"><span className="sr-only">Before your ratings </span>{f1(before)}</s>}{f1(ai)}</>;
  // Your rating: the number, and ↺ while it is yours. The card's cell carries the "yours" pill; the panel says it to screen readers
  // only (its bar, which named whose score it is, is hidden from them while locked).
  const you = mine != null ? (
    <>
      {cols === 5 && <span className="sr-only">Yours </span>}
      <b>{f1(mine)}</b>
      {cols === 3 && <YoursBadge>{copy.yours.badge}</YoursBadge>}
      {reset && !busy && resetBtn(reset)}
    </>
  ) : undo && resetBtn(undo);
  return (
    <li {...li} className={cn('grid min-h-[26px] grid-cols-subgrid items-center gap-y-1 text-[12.5px]', cols === 5 ? 'col-span-5' : 'col-span-3')}>
      <span className="text-muted-foreground">{label}</span>
      {onSet
        ? <ScoreBar shown={shown} empty={empty} name={name} onSet={onSet} knob={cols === 5} inert={busy} />
        : <div aria-hidden data-testid="bar" className="score-bar" style={shown == null ? undefined : { backgroundImage: barFill(shown) }} />}
      {cols === 5 ? (
        <>
          <span className="inline-flex items-center justify-end gap-1 tabular-nums">{aiCol}</span>
          <span className="inline-flex items-center justify-end gap-1 tabular-nums">{you}</span>
          <span className="text-right">{noteToggle}</span>
        </>
      ) : (
        <span className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">{aiCol}{you}</span>
      )}
      {note && <span className="col-[2/-1] -mt-0.5 text-[11.5px] text-muted-foreground [overflow-wrap:anywhere]">{note}</span>}
      {noteLine && <div className="col-[2/-1] -mt-0.5">{noteLine}</div>}
    </li>
  );
}

/** Hidden while a score run is in progress (as its siblings are): after its own POST returns the run is still going, and a second press would queue another. */
function Rescore({ id, busy, inert }: { id: number; busy: boolean; inert: boolean }) {
  const run = useRun();
  if (busy) return null;
  return <Button variant="link" size="sm" className="h-auto p-0 text-[11.5px]" disabled={run.isPending || inert} onClick={() => run.mutate({ id, kind: 'score' })}>{run.isPending ? 'Re-scoring…' : 'Re-score'}</Button>;
}

/** Bonus & equity is the one criterion a score can lack (a job scored before it existed): 'bonus_equity' in the breakdown is a stored number
 * or null (the post says nothing); absent is "not scored yet", with the single-job score run to fill it. A job with no breakdown at all reads as every row does.
 * The AI's own words on what it read come from `bonusEquityFrom`, shown as text. */
export function rowExtras(d: JobDetail, k: ScoreKey, mine: number | null, inert = false): { empty?: string; note?: React.ReactNode } {
  const b = d.scoreDetail?.breakdown;
  if (k !== 'bonus_equity' || !b) return {};
  if (!('bonus_equity' in b)) return { empty: 'not scored yet', note: <>Scored before this row existed. <Rescore id={d.id} busy={!!d.progress} inert={inert} />{mine != null && ' Your rating counts against the AI overall until then.'}</> };
  if (b.bonus_equity == null) return { empty: 'not stated', note: mine != null ? 'Not stated in the post, so the AI left it out. Your rating counts against the AI overall.' : null }; // unrated: just the italic word, as v2
  const from = d.scoreDetail?.bonusEquityFrom;
  return { note: from ? `AI read: ${from}` : null };
}

/** A drag to `n` on a draft, for the panel and the rejected card. A value equal to the AI's is no rating (it would only show
 * "+0"): it clears a saved one, or adds nothing when there is none. */
export function draftScore(draft: YourScoresPatch, k: BreakdownKey, n: number | null, ai: number | null, saved: number | undefined): YourScoresPatch {
  const { [k]: _, ...m } = draft;
  return n != null && n !== ai ? { ...m, [k]: n } : saved == null ? m : { ...m, [k]: null };
}

/** What a draft sends: draftScore again, as a refetch may have moved the AI's score onto a drafted value since the drag, less what
 * is already saved. Shared by the panel and the rejected card. */
export function draftChanges(d: JobDetail, draft: YourScoresPatch, saved: YourScores): YourScoresPatch {
  const now = BREAKDOWN_KEYS.reduce((m, k) => (k in m ? draftScore(m, k, m[k] ?? null, aiOf(d, k), saved[k]) : m), draft);
  return Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== (saved[k as BreakdownKey] ?? null)));
}

/** The AI's score of one criterion at the precision the row displays (1 decimal). */
const aiOf = (d: JobDetail, k: BreakdownKey) => { const raw = d.scoreDetail?.breakdown?.[k]; return raw == null ? null : Number(raw.toFixed(1)); };

function ScoreRow({ d, k, mine, onSet, busy }: { d: JobDetail; k: BreakdownKey; mine: number | null; onSet?: (n: number | null) => void; busy: boolean }) {
  const n = useNoteSave(d, k);
  const raw = d.scoreDetail?.breakdown?.[k];
  // The stored value is the AI's own moved by the learned preferences (nets); 0 when none moved it.
  const s = d.scoreDetail;
  const net = raw != null && s?.learned && s.breakdown ? (nets(s.learned.adjustments, s.breakdown)[k] ?? 0) : 0;
  const before = net && raw != null ? Number((raw - net).toFixed(1)) : null;
  return (
    <ScoreRowLook label={SCORE_LABEL[k]} ai={aiOf(d, k)} mine={mine} before={before} cols={5} onSet={onSet} busy={busy}
      reset={onSet ? () => onSet(null) : null} {...rowExtras(d, k, mine)} noteToggle={n.toggle} noteLine={n.line} li={{ onBlur: n.blur }} />
  );
}

/** Always computed from the criteria: the saved ratings, or while editing the draft's. */
function OverallBox({ d, scores }: { d: JobDetail; scores: YourScores }) {
  const weights = d.scoreWeights ?? DEFAULT_WEIGHTS;
  const eff = effectiveScore(d.scoreDetail, scores, weights);
  // The struck number: the AI's weighted average of its own criteria, what the box shows with nothing of yours in it.
  const ai = effectiveScore(d.scoreDetail, {}, weights).score;
  const rated = BREAKDOWN_KEYS.some((k) => scores[k] != null);
  return (
    <div data-testid="overall" className="my-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-muted px-2.5 py-2 text-[13px]">
      <span>Overall</span>
      <span className="text-xl font-bold tabular-nums">{eff.score == null ? '-' : f1(eff.score)}</span>
      {/* Compared as shown: the AI's 5.04 and a recomputed 5.0 both read 5.0. */}
      {ai != null && eff.score != null && rated && f1(eff.score) !== f1(ai) && <s className="text-muted-foreground">{copy.yours.ai(f1(ai))}</s>}
      {eff.rated === BREAKDOWN_KEYS.length && <YoursBadge>{copy.yours.badge}</YoursBadge>}
      <span className="basis-full text-xs text-muted-foreground">{scoreCaption(eff)}</span>
    </div>
  );
}

/** The fit breakdown: locked until Edit score, then a draft that only the check button sends, all changes in one PUT. The draft
 * lives here, so closing the sheet or opening another job (the body is keyed by job) drops it. */
function YourBreakdown({ d }: { d: JobDetail }) {
  const saved = usePendingScores(d);
  const [draft, setDraft] = useState<YourScoresPatch | null>(null); // null: locked
  const editing = draft !== null;
  const save = useSetScores(d.id, { silent: true });
  const track = useLostSave();
  const scores = { ...saved, ...draft } as YourScores; // a null in the draft is a rating it clears
  for (const k of BREAKDOWN_KEYS) if (scores[k] == null) delete scores[k];
  const box = useRef<HTMLDivElement>(null);
  const pencil = useRef<HTMLButtonElement>(null);
  // Edit focuses the first slider; leaving it gives focus back to the pencil, unless the user has moved it out meanwhile.
  const was = useRef(false);
  useEffect(() => {
    if (was.current === editing) return;
    was.current = editing;
    if (editing) box.current?.querySelector('input')?.focus();
    else if (focusLost(box.current) || box.current?.contains(document.activeElement)) pencil.current?.focus();
  }, [editing]);
  const leave = () => { setDraft(null); save.reset(); };
  // A ref: `isPending` reaches this render only on react-query's next tick, and a second press lands before it.
  const out = useRef(false);
  const send = () => {
    if (out.current) return;
    const changed = draftChanges(d, draft ?? {}, saved);
    if (!Object.keys(changed).length) return leave();
    // mutateAsync: the box can be gone before it settles (sheet closed, Why collapsed), and then a toast must say it failed.
    const lost = track(`scores-${d.id}`, copy.yours.lostSaveError(jobInSentence(d)));
    out.current = true;
    save.mutateAsync(changed).then(leave, lost.failed).finally(() => { out.current = false; });
  };
  const set = (k: BreakdownKey, n: number | null) => setDraft((m) => m && draftScore(m, k, n, aiOf(d, k), saved[k]));
  const backToAi = () => {
    box.current?.querySelector('input')?.focus(); // the link goes away with the last rating
    for (const k of BREAKDOWN_KEYS) set(k, null);
  };
  // A click's second (detail 2) lands on the button the first put there.
  const once = (on: () => void) => (e: React.MouseEvent) => { if (e.detail < 2) on(); };
  const own = editing && !save.isPending;
  return (
    // data-own-escape: while editing, Escape drops the draft and the panel stays. With a save out it is the panel's again.
    <div ref={box} data-own-escape={own || undefined} onKeyDown={(e) => { if (own && e.key === 'Escape') leave(); }}>
      <OverallBox d={d} scores={scores} />
      <div className="mt-3 flex min-h-7 items-center justify-between">
        <b className="text-xs">Fit breakdown</b>
        {editing ? (
          <span className="inline-flex gap-1.5">
            <Button size="icon-sm" className="max-sm:size-10" title="Save scores" aria-label="Save scores" disabled={save.isPending} onClick={once(send)}><Check /></Button>
            <Button size="icon-sm" variant="outline" className="max-sm:size-10" title="Cancel" aria-label="Cancel" disabled={save.isPending} onClick={once(leave)}><X /></Button>
          </span>
        ) : (
          <Button ref={pencil} size="icon-sm" variant="ghost" className="max-sm:size-10" title="Edit score" aria-label="Edit score" onClick={once(() => setDraft({}))}><Pencil /></Button>
        )}
      </div>
      <ul aria-label="Fit breakdown" className="my-2 grid grid-cols-[98px_minmax(0,1fr)_auto_auto_auto] gap-x-2 gap-y-1.5">
        {BREAKDOWN_KEYS.map((k) => <ScoreRow key={k} d={d} k={k} mine={scores[k] ?? null} onSet={editing ? (n) => set(k, n) : undefined} busy={save.isPending} />)}
      </ul>
      {editing && (
        <p className="text-xs text-muted-foreground">
          {copy.yours.hint}{BREAKDOWN_KEYS.some((k) => scores[k] != null) && <> <Button variant="link" size="sm" className="h-auto p-0 text-xs" disabled={save.isPending} onClick={backToAi}>{copy.yours.back}</Button></>}
        </p>
      )}
      {save.isError && <p role="alert" className="mt-2 rounded-md bg-lo-soft px-3 py-2 text-[13px] text-lo">{copy.yours.saveError}</p>}
    </div>
  );
}

/** A hand job the AI never scored, with a profile to score it against: its Why offers Score it, the one way to score it. */
export const handNoAi = (d: JobDetail) => d.byHand && !d.scoreDetail && !d.unscored && !d.noProfile;

export function Why({ d, onLearned }: { d: JobDetail; onLearned: () => void }) {
  const s = d.scoreDetail;
  const run = useRun();
  // Set by Score it, which goes away once the chain starts: focus left on nothing then goes to the Why, once, and not after the user moved
  // it out or the press failed (the button stays). preventScroll: the user did not ask to go there.
  const box = useRef<HTMLDivElement>(null);
  const keep = useRef(false);
  useEffect(() => { if (keep.current && focusLost(box.current)) { keep.current = false; box.current?.focus({ preventScroll: true }); } });
  // A ref, never disabled: a disabled button drops the focus it holds, and a second click lands before the render that would disable it.
  const out = useRef(false);
  const scoreIt = () => {
    if (out.current) return;
    out.current = keep.current = true;
    run.mutate({ id: d.id, kind: 'score' }, { onError: () => { keep.current = false; }, onSettled: () => { out.current = false; } });
  };
  // A learned rule's hit is also in dealbreakersHit (the score caps on it); it reads as its own line, the user's chips as theirs.
  const learnedTexts = (s?.learnedHits ?? []).map((h) => h.text);
  const chips = chipHits(s?.dealbreakersHit, s?.learnedHits);
  // Each case named: a job none covers (a failed score run) has no line here.
  const lead = s ? s.rationale
    : d.unscored ? 'No score yet. Re-score from the ⋯ menu to get one.'
    : d.noProfile ? 'Add your resume and preferences on the Profile page; every researched job then gets scored.'
    : handNoAi(d) && <>{copy.yours.handNoAi} {!d.progress && <Button variant="link" size="sm" className="h-auto p-0 underline" onClick={scoreIt}>{copy.yours.scoreIt}</Button>}</>;
  return (
    <div ref={box} tabIndex={-1} data-testid="why" className="outline-none" onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) keep.current = false; }}>
      {lead && <p>{lead}</p>}
      <LearnedLine d={d} onLearned={onLearned} />
      {/* Rows only once the post is read: before that there is nothing to rate. */}
      {d.parse && <YourBreakdown d={d} />}
      {s && <div className="mt-2 grid grid-cols-2 gap-3"><List title="Strengths" items={s.strengths} /><List title="Gaps" items={s.gaps} /></div>}
      {s && d.profileVersion != null && d.scoredAt && <p className="mt-2 text-xs text-muted-foreground">Scored {shortDate(d.scoredAt)} against profile v{d.profileVersion}.</p>}
      {chips.length > 0 && <p className="mt-2 text-xs text-lo">{copy.yours.dealbreakerCapped(chips.join(', '))}</p>}
      {!!learnedTexts.length && <p className="mt-2 text-xs text-lo">{copy.yours.learnedCapped(learnedTexts.join(', '))}</p>}
    </div>
  );
}

// Source links open only for http(s); anything else is shown as plain text.
const isWeb = (u: string) => /^https?:\/\//i.test(u);
const SURE: Record<NonNullable<Client['sure']>, string> = { high: 'Very likely', medium: 'Likely', low: 'Unsure' };
const sureOf = (c: Client) => (c.how === 'post' ? 'Named in the post' : c.how === 'user' ? 'You set it' : c.sure && SURE[c.sure]);
const KIND: Partial<Record<NonNullable<NonNullable<JobDetail['parse']>['postedBy']>[number]['kind'], string>> = { aggregator: 'aggregator', agency: 'agency', recruiter: 'recruiter' };
/** Text cut to 3 lines, with More / Less only when it runs longer (measured). Research stored before the server cut why ran to 1,869
 * characters. */
function Clamp({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  // Measured while cut, and again whenever the paragraph's size changes (a narrower panel can make a short text overflow).
  useLayoutEffect(() => {
    const p = ref.current;
    if (!p || open) return;
    const measure = () => setOver(p.scrollHeight > p.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(p);
    return () => ro.disconnect();
  }, [text, open]);
  return (
    <>
      <p ref={ref} className={cn('wrap-anywhere', !open && 'line-clamp-3')}>{text}</p>
      {over && <Button type="button" size="sm" variant="link" aria-expanded={open} className="h-auto p-0 text-xs" onClick={() => setOpen(!open)}>{open ? 'Less' : 'More'}</Button>}
    </>
  );
}

/** The section's summary: the company's name when known, then when it was researched. */
export const companySummary = ({ companyResearch: c }: JobDetail) => {
  if (c?.searchedAt) return 'client not named';
  const name = c?.client?.name ?? c?.research?.name;
  const when = c?.research ? `researched ${shortDate(c.research.researchedAt)}` : 'not researched';
  return name ? `${name} · ${when}` : when;
};

/** "I know the client" and "Not the client? Set it": a name box that researches the typed company. The server's 400 shows under it. */
export function KnowClient({ id, label, link = false }: { id: number; label: string; link?: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const errId = useId();
  const run = useRun({ silent: true });
  const opener = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  // Closing (Save, Cancel, Escape) gives focus back to the button that opened the box, which mounts again on close.
  useEffect(() => {
    if (!open && refocus.current) opener.current?.focus();
    refocus.current = false;
  }, [open]);
  if (!open) return <Button ref={opener} size="sm" variant={link ? 'link' : 'outline'} className={cn(link && 'h-auto p-0 text-xs')} onClick={() => setOpen(true)}>{label}</Button>;
  const close = () => { refocus.current = true; setOpen(false); setName(''); run.reset(); };
  const ready = !!name.trim() && !run.isPending;
  return (
    // A form, so Enter in the box saves; Escape anywhere in it cancels the box only (data-own-escape: the panel leaves that Escape alone).
    <form
      data-own-escape
      className="mt-2 grid w-full gap-1.5"
      onSubmit={(e) => { e.preventDefault(); if (ready) run.mutate({ id, kind: 'research', client: name }, { onSuccess: close }); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}
    >
      <div className="flex flex-wrap gap-1.5">
        <Input aria-label="Client company name" placeholder="Client company name" maxLength={120} autoFocus value={name} aria-invalid={inputRefused(run.error) || undefined} aria-describedby={run.error ? errId : undefined} className="w-auto min-w-0 flex-1 basis-48" onChange={(e) => setName(e.target.value)} />
        <Button type="submit" size="sm" disabled={!ready}>Save</Button>
        <Button type="button" size="sm" variant="ghost" onClick={close}>Cancel</Button>
      </div>
      {run.error && <p id={errId} role="alert" className="text-xs text-lo">{run.error.message}</p>}
    </form>
  );
}

// The research step's own running text (ui-spec States) over skeleton lines: "Researching Turing… this takes a few minutes." or "Looking
// for the client Ladders is hiring for…". The Progress block shows the step too (accepted duplication). A waiting run is not on its
// step: it shows its wait instead.
export function Loading({ progress: { label, waiting, phase } }: { progress: NonNullable<JobDetail['progress']> }) {
  return (
    <>
      <p className="break-words text-muted-foreground">{waiting ?? (phase === 'researching' ? `${label}… this takes a few minutes.` : `${label}…`)}</p>
      {[70, 90, 55].map((w) => <Skeleton key={w} data-testid="skeleton" className="my-2 h-3" style={{ width: `${w}%` }} />)}
    </>
  );
}

// Another job named as this one is (same company and title) reads as this job: its column, as its card names it, or that it is archived
// tells them apart.
const otherJob = (o: JobRef, d: JobDetail) => {
  const name = `${jobInSentence(o)} · ${o.title}`;
  return name === `${jobInSentence(d)} · ${d.title}` ? `${name}, ${o.archived ? 'archived' : `in ${columnLabel(o.status)}`}` : name;
};

function Chain({ d, client }: { d: JobDetail; client: Client }) {
  // A parse from before the chain has no posters; the server names the one the client search found (via).
  const posters = d.parse?.postedBy ?? d.via.map((name) => ({ name, kind: 'other' as const }));
  const site = siteName(d.url); // '' for a hand job with no link: no site chip
  // "Ladders → Ladders (aggregator)" says one thing twice: the site chip goes when it is the first poster. No posters (an old parse has
  // none): no arrows, only how a searched client was found.
  const chips = !posters.length ? [] : [
    ...(!site || site.toLowerCase() === posters[0]?.name.toLowerCase() ? [] : [site]),
    ...posters.map((p) => (KIND[p.kind] ? `${p.name} (${KIND[p.kind]})` : p.name)), client.name,
  ];
  const sure = sureOf(client);
  return (
    <div data-testid="chain" className="my-2 rounded-md bg-muted px-3 py-2 text-[13px]">
      {!!chips.length && <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        {chips.map((c, i) => (
          // Each arrow stays with the chip after it, so a wrapped chain never ends a line on an arrow. A screen reader hears "to" instead
          // of the arrow. A long unbreakable name wraps inside its chip.
          <span key={i} className="inline-flex max-w-full items-center gap-x-1.5">
            {i > 0 && <><span className="sr-only"> to </span><span className="text-muted-foreground" aria-hidden>→</span></>}
            <span data-testid="chip" className={cn('min-w-0 rounded-full border bg-background px-2 py-px break-words', i === chips.length - 1 && 'border-primary font-semibold text-primary')}>{c}</span>
          </span>
        ))}
      </div>}
      <div className={cn(!!chips.length && 'mt-1')}>
        {client.why && <Clamp text={client.why} />}
        {sure && <> <b>{sure}.</b></>}
      </div>
      {!!client.evidence?.length && <div className="mt-1 flex flex-wrap gap-x-2">{client.evidence.map((u) => <WebLink key={u} u={u} />)}</div>}
    </div>
  );
}

export function Company({ d }: { d: JobDetail }) {
  const c = d.companyResearch;
  const run = useRun();
  const r = c?.research;
  // A research run with nothing to show yet: its running text. Over shown research, the research stays (the run shows above the sections).
  if (d.progress?.step === 3 && !r) return <><Loading progress={d.progress} /><InsightsSkeleton /></>;
  if (!c) return <p>No research yet.</p>;
  const research = (intent?: 'refresh') => run.mutate({ id: d.id, kind: 'research', ...(intent && { intent }) });
  const searched = c.searchedAt;
  // The newest research found no client (searchedAt, its finish time): the not-enough-info state, with its own "I know the client". (A
  // live research run shows skeleton lines instead, but it never coexists with the research failure that would offer a second button.)
  if (searched) {
    return (
      <>
        <div className="rounded-md bg-mid-soft px-3 py-2 text-[13px] text-mid">
          <p><b>Not enough info:</b> we don't know who the client is, so the company was not researched.</p>
          {c.why && <Clamp text={c.why} />}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">Searched {shortDate(searched)}.</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => research()}>Search again</Button>
          <KnowClient id={d.id} label="I know the client" />
        </div>
      </>
    );
  }
  const name = c.client?.name ?? r?.name;
  const stale = !!r?.stale;
  const older = `older than ${RESEARCH_TTL_DAYS} days`;
  return (
    <>
      {r && (
        // Inline flow, not a flex row: Refresh follows the text's last line (as in the prototype) instead of dropping to a line of its own.
        <div className="mb-1 text-xs leading-6 text-muted-foreground">
          <span>
            Researched {shortDate(r.researchedAt)} for {r.forJob ? `another job (${otherJob(r.forJob, d)})` : 'this job'} ·{' '}
            {stale ? <span className="text-mid">{older}</span> : `kept until ${shortDate(r.keptUntil)}`}
          </span>{' '}
          <Button size="sm" variant="outline" className="ml-1 h-6 px-2 align-middle text-xs" disabled={d.progress?.step === 3 || c.refreshing || run.isPending} onClick={() => research('refresh')}>{c.refreshing ? 'Refreshing…' : 'Refresh'}</Button>
        </div>
      )}
      {c.refreshing && stale && (
        <p className="my-2 rounded-md bg-mid-soft px-3 py-2 text-[13px] text-mid">This research is from {shortDate(r.researchedAt)}, {older}. Refreshing now; it is shown until the new one is ready.</p>
      )}
      {c.refreshError && (
        <div className="my-2 flex flex-wrap items-center gap-2 rounded-md bg-lo-soft px-3 py-2 text-[13px] text-lo">
          <span className="min-w-0 flex-1">Refresh failed: {c.refreshError.message.trim().replace(/\.+$/, '')}.{r && ` Showing the research from ${shortDate(r.researchedAt)}.`}</span>
          <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => research('refresh')}>Retry</Button>
        </div>
      )}
      {/* The chain pairs the client with the post it was found for: research from before a re-read is shown without it. */}
      {/* A searched client shows how it was found even on an old parse with no posters; the arrows need the posters. */}
      {c.client && c.sinceRead && (!!d.parse?.postedBy?.length || c.client.how === 'search') && <Chain d={d} client={c.client} />}
      {name && <KnowClient id={d.id} label="Not the client? Set it" link />}
      {r ? <Insights d={d} r={r} onRerun={() => research('refresh')} /> : <p>No research yet.</p>}
    </>
  );
}

export function Description({ d }: { d: JobDetail }) {
  const p = d.parse;
  return (
    <>
      <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
        <dt className="text-muted-foreground">Technologies</dt>
        <dd className="flex flex-wrap gap-1">{p?.technologies?.length ? p.technologies.map((t) => <span key={t} className="rounded-full bg-muted px-2 py-px text-xs">{t}</span>) : p ? copy.notListed : null}</dd>
        <dt className="text-muted-foreground">Salary as posted</dt>
        <dd className="break-words">{d.salary ?? (p ? copy.notListed : null)}</dd>
        {/* Text the user pasted was read, not the link (often a login page); Open post still opens the link. */}
        {(d.pasted || d.url !== '') && (
          <>
            <dt className="text-muted-foreground">{d.pasted ? 'Source' : 'Link'}</dt>
            <dd className="break-all">{d.pasted ? 'Pasted text' : isWeb(d.url) ? <a href={d.url} target="_blank" rel="noopener noreferrer" className="text-primary underline">{d.url}</a> : d.url}</dd>
          </>
        )}
      </dl>
      {p ? <p className="mt-2 whitespace-pre-line">{(p.description ?? '').trim() ? p.description : copy.notListed}</p> : <p>Not read yet.</p>}
      {!!p?.benefits.length && <p className="mt-2"><b>Benefits listed:</b> {p.benefits.join(', ')}</p>}
    </>
  );
}

export function Timeline({ d }: { d: JobDetail }) {
  return (
    <ul className="my-1 ml-1 border-l-2">
      {d.timeline.map((e, i) => (
        <li key={i} className="py-0.5 pl-3 text-[13px]">
          <time className="mr-2 text-muted-foreground">{shortDate(e.at)}</time>
          {e.fromStatus ? `Moved to ${statusLabel(e.toStatus)}` : d.byHand ? copy.addedByHand : copy.linkAdded}{e.outcome && ` (${e.outcome})`}{e.note && `: ${e.note}`}
        </li>
      ))}
    </ul>
  );
}

const NOTES_DEBOUNCE_MS = 600;
// Saves 600 ms after the last keystroke. An edit still waiting when the box unmounts (section collapsed, sheet closed) is saved then.
export function Notes({ id, initial }: { id: number; initial: string }) {
  const [text, setText] = useState(initial);
  const patch = usePatchJob();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const dirty = useRef<string | null>(null);
  const save = useRef(() => undefined as void);
  save.current = () => { clearTimeout(timer.current); if (dirty.current !== null) patch.mutate({ id, notes: dirty.current }); dirty.current = null; };
  useEffect(() => () => save.current(), []);
  return (
    <Textarea
      aria-label="Notes" rows={3} value={text} placeholder="Anything you want to remember about this job"
      onChange={(e) => { setText(e.target.value); dirty.current = e.target.value; clearTimeout(timer.current); timer.current = setTimeout(() => save.current(), NOTES_DEBOUNCE_MS); }}
    />
  );
}
