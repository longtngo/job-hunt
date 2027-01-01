import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { outcomeWord } from '@/lib/company';
import { hold, useDrafts } from '@/lib/drafts';
import { useDraft, useSave } from '@/lib/drafts';
import { createPortal } from 'react-dom';
import { onlineManager, useIsMutating, useMutation, useMutationState, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { ChevronRight, MessageSquare, Minus, Check, Pencil, RotateCcw } from 'lucide-react';
import { columnLabel, statusLabel } from '@/features/shared/MetaLine';
import { YoursBadge } from '@/features/shared/RatedBadge';
import { tier } from '@/features/shared/ScoreTile';
import { BREAKDOWN_KEYS, chipHits, clearsLine, copy, DEFAULT_WEIGHTS, effectiveScore, nets, overall, RESEARCH_TTL_DAYS, SCORE_LABEL, scoreCaption, shares, type BreakdownKey, type Client, type JobDetail, type JobRef, type ScoreKey, type YourScores, type YourScoresPatch } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useJobSkills, useLostSave, usePatchJob, usePendingScores, useRun, useSetNote, useSetScores } from '@/api/hooks';
import { isWeb, jobInSentence, shortDate, siteName } from '@/lib/format';
import { cn } from '@/lib/utils';
import { focusLost } from '@/lib/return-focus';
import { api, ApiError, inputRefused } from '@/api/client';
import { toast } from '@/lib/messages';
import { useMounted } from '@/lib/use-mounted';
import { holdUnload } from '@/features/profile/leave';
import { CONTROL } from '@/features/profile/SettingRow';
import { Insights, InsightsSkeleton, WebLink } from './Insights';
import { LearnedLine } from './LearnedLine';
import { OtherPosts } from './OtherPosts';
import { useSkillActions } from './skills/actions';
import { MatchingLine, NO_SKILLS, skillsState, Waits } from './skills/parts';
import { Requirements } from './skills/Why';

// An empty list shows no heading: a bare "Gaps" reads as gaps left out.
const List = ({ title, items, icon: Icon, tone }: { title: string; items: string[]; icon: typeof Check; tone: string }) => !!items.length && (
  <div>
    <h3 className="text-sm font-semibold">{title}</h3>
    <ul>{items.map((x) => <li key={x} className="mt-2 flex gap-2"><Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', tone)} /><span className="min-w-0 wrap-anywhere">{x}</span></li>)}</ul>
  </div>
);

// The bar's fill: the band colour the score tile uses, as CSS variables so the bar paints its own background. Read by ScoreBar's
// render and by its drag paint, so the edge and the colour can never disagree between the two.
const FILL = { hi: 'var(--hi)', mid: 'var(--mid)', lo: 'var(--lo)' } as const;
const barFill = (v: number) => `linear-gradient(to right, ${FILL[tier(v)]} ${Math.round(v * 10)}%, transparent ${Math.round(v * 10)}%)`;
const f1 = (n: number) => n.toFixed(1);
/** A criterion's name as the job's view writes it: in words, no sign. */
export const criterionName = (k: BreakdownKey) => (k === 'bonus_equity' ? 'Bonus and equity' : SCORE_LABEL[k]);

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
  const label = criterionName(k);
  // An absent field is none: `JobDetail` is fetched with no zod parse, so a mock or a captured body without it is undefined.
  const stored = d.yourNotes?.[k] ?? '';
  const has = stored !== '';
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  // Words not sent yet: Escape closes the line and keeps them.
  const drafts = useDrafts<string>();
  const key = `score-note:${d.id}:${k}`;
  const type = (v: string) => { setText(v); if (v === stored) drafts.delete(key); else hold(drafts, key, v); };
  const toggle = useRef<HTMLButtonElement>(null);
  const errId = useId();
  // The text the last send carried, '' until one is made. Escape closes the line but leaves the failure showing, and the editor is
  // gone by then, so reopening brings back what failed rather than the stored note - ui-spec: the note's text kept. A failed clear
  // is the same case: it carries `''`, and `m.isError` is what reopens it empty. `m.isError` also keeps a successful whitespace
  // clear right: a whitespace-only note is stored as NULL, so after it `stored` is "" and the last send was
  // "   ", and showing `stored` is right there, not the whitespace. Set on every send, unchanged included.
  const tried = useRef<string | null>(null);
  // Only a changed text is sent, so opening the line and closing it again writes nothing and cannot clear a stored note. A failure
  // keeps the line open with its text: "Enter again" retries it, and the error shows under it (design §9).
  const send = (t: string): Promise<boolean> => {
    tried.current = t;
    const done = () => { if (drafts.get(key) === t) drafts.delete(key); return true; };
    if (t === stored) return Promise.resolve(done()); // nothing changed: nothing to send, and the line may close
    const lost = track(`note-${d.id}-${k}`, copy.yours.lostNoteError(label, jobInSentence(d)));
    // mutateAsync: the row can be gone before it settles (panel closed, Why collapsed), and then a toast must say it failed.
    return m.mutateAsync({ note: { [k]: t } }).then(done, () => { lost.failed(); return false; });
  };
  // Browser Back (and a sheet closed from outside) takes the row away with the line open and no blur: send it then, as `Notes` does.
  // Not what was already sent.
  const leave = useRef(() => undefined as void);
  leave.current = () => { if (open && text !== tried.current) void send(text); };
  useEffect(() => () => leave.current(), []);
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
          <Textarea aria-label={`Note on ${label}`} aria-invalid={inputRefused(m.error) || undefined} aria-describedby={m.isError ? errId : undefined} placeholder="Optional note: why this score" autoFocus rows={1} className="min-h-8 py-1 text-[12.5px]" value={text} onChange={(e) => type(e.target.value)} />
        </form>
      )}
      {m.isPending && <p role="status" className="text-xs text-muted-foreground">{copy.yours.noteSaving(label)}</p>}
      {m.isError && <p id={errId} role="alert" className="rounded-md bg-lo-soft px-3 py-2 text-[13px] text-lo">{copy.yours.noteError(label)}</p>}
    </>
  ) : null;
  return {
    // The icon's fill is the only signal that a note exists; the name says which of the two the row is in.
    toggle: (
      <Button ref={toggle} size="sm" variant="ghost" className="size-[36px] p-0 text-muted-foreground compact:size-[44px]" aria-expanded={open}
        aria-label={has ? `Edit your note on ${label}` : `Add a note on ${label}`} title={has ? `Edit your note on ${label}` : `Add a note on ${label}`}
        onClick={() => { if (open) shut(text); else { if (!m.isError) tried.current = null; setText(drafts.get(key) ?? (m.isError ? tried.current ?? '' : stored)); setOpen(true); } }}>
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
 * `before`: the AI's own value, when learned preferences moved it to `ai`. `source`: whose number `ai` is. */
export function rowName(label: string, mine: number | null, ai: number | null, before: number | null = null, empty = NO_SCORE, source = 'AI'): string {
  const act = mine != null ? `Change your ${label} score` : ai != null ? `Set your own ${label} score` : `Rate ${label} yourself`;
  const aiText = ai != null && `${source} ${f1(ai)}${before != null ? `, adjusted from ${f1(before)} by your ratings` : ''}`;
  return `${label}: ${mine != null ? `yours ${f1(mine)}${ai != null ? `, ${source} ${f1(ai)}` : ''}` : aiText || empty}. ${act}`;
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
export function ScoreRowLook({ label, ai, mine, before = null, share, matched = false, cols = 3, onSet, busy = false, reset, undo, resetTitle = matched ? 'Back to the skill match' : `Back to the AI's ${label}`, li, empty, note, noteToggle, noteLine }: {
  label: string; ai: number | null; mine: number | null; before?: number | null; /** Percent of the overall, beside the note toggle (the panel). */ share?: number; /** `ai` is the skill match, not the AI's number. */ matched?: boolean; /** 3: name, bar, the packed value (the card). 5: name, bar, the AI's rate, your rating, the note toggle (the panel). */ cols?: 3 | 5;
  onSet?: (n: number) => void; /** A save is out: the bar and ↺ take nothing. */ busy?: boolean;
  reset?: (() => void) | null; /** On a row showing the AI's value: puts back what a draft cleared (the card's). */ undo?: (() => void) | null; resetTitle?: string; li?: React.ComponentProps<'li'>;
  /** What the AI's column reads on a row the AI gave nothing for, and a small line under it: see `rowExtras`. */ empty?: string; note?: React.ReactNode;
  /** The user's own note (the panel's fifth column only, from `useNoteSave`): the toggle, and the line under the row its editor and
   * its save's status or alert draw. It is not `note` above, which is `rowExtras`' own supplementary line. */ noteToggle?: React.ReactNode; noteLine?: React.ReactNode;
}) {
  const shown = mine ?? ai;
  const stacked = cols === 5 && !!onSet;
  const name = rowName(label, mine, ai, before, empty, matched ? 'skill match' : 'AI');
  // ↺ skips a double click's second click (detail 2): it lands on what the first put there, the next row's ↺.
  // The panel's ↺ goes away as it drops the rating, so focus moves to the row's bar first (the card refocuses its own).
  const resetBtn = (on: () => void) => <Button size="sm" variant="ghost" className="size-[36px] p-0 text-muted-foreground compact:size-[44px]" title={resetTitle} aria-label={`Reset ${label}`} onClick={(e) => { if (e.detail >= 2) return; if (cols === 5) e.currentTarget.closest('li')?.querySelector('input')?.focus(); on(); }}><RotateCcw className="size-3.5" /></Button>;
  // The AI's rate: struck once the criterion is rated, else the value it gave, else what stands in for a number on this row.
  const aiCol = ai == null
    ? <span className={cn('text-muted-foreground', empty && 'italic')}>{empty ?? '–'}</span>
    : mine != null
      ? <s title={matched ? 'Skill match' : "AI's score"} className="text-muted-foreground"><span className="sr-only">{matched ? 'Skill match ' : 'AI '}</span>{f1(ai)}</s>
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
    <li {...li} className={cn('grid grid-cols-subgrid items-center gap-y-1', cols === 5 ? 'col-span-5 min-h-9 text-sm max-[840px]:min-h-11' : 'col-span-3 min-h-[26px] text-[12.5px]')}>
      <span className={cn('text-muted-foreground', stacked && '@max-[500px]:col-span-2')}>{label}</span>
      {/* Editing on a narrow panel: the slider takes a whole line of its own, so a finger has room. */}
      {onSet
        ? <div className={cn('grid', stacked && '@max-[500px]:order-last @max-[500px]:col-span-full @max-[500px]:h-11 @max-[500px]:content-center')}><ScoreBar shown={shown} empty={empty} name={name} onSet={onSet} knob={cols === 5} inert={busy} /></div>
        : <div aria-hidden data-testid="bar" className="score-bar" style={shown == null ? undefined : { backgroundImage: barFill(shown) }} />}
      {cols === 5 ? (
        <>
          <span className="inline-flex items-center justify-end gap-1 tabular-nums">{aiCol}</span>
          <span className="inline-flex items-center justify-end gap-1 tabular-nums">{you}</span>
          <span className="inline-flex items-center justify-end gap-1">{share != null && <span data-testid="share" className="min-w-9 text-right text-muted-foreground tabular-nums">{Math.round(share)}%</span>}{noteToggle}</span>
        </>
      ) : (
        <span className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">{aiCol}{you}</span>
      )}
      {note && <span className={cn('-mt-0.5 text-muted-foreground [overflow-wrap:anywhere]', cols === 5 ? 'col-span-full text-xs' : 'col-[2/-1] text-[11.5px]', stacked && '@max-[500px]:order-last')}>{note}</span>}
      {noteLine && <div className={cn('col-[2/-1] -mt-0.5', stacked && '@max-[500px]:order-last @max-[500px]:col-span-full')}>{noteLine}</div>}
    </li>
  );
}

/** Hidden while a score run is in progress (as its siblings are): after its own POST returns the run is still going, and a second press would queue another. */
function Rescore({ id, busy, inert }: { id: number; busy: boolean; inert: boolean }) {
  const run = useRun();
  if (busy) return null;
  return <Button variant="link" size="sm" className="h-auto p-0 text-[11.5px]" disabled={run.isPending || inert} onClick={() => run.mutate({ id, kind: 'score' })}>{run.isPending ? 'Re-scoring…' : 'Re-score'}</Button>;
}

/** Bonus and equity is the one criterion a score can lack (a job scored before it existed): 'bonus_equity' in the breakdown is a stored number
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

/** The score of one criterion that your rating replaces, at the precision the row displays (1 decimal): the AI's, or for Skills the match when there is one. */
const aiOf = (d: JobDetail, k: BreakdownKey) => { const raw = (k === 'skills' ? d.skillScore : null) ?? d.scoreDetail?.breakdown?.[k]; return raw == null ? null : Number(raw.toFixed(1)); };

const rulesOf = (d: JobDetail) => ({ weights: d.scoreWeights ?? DEFAULT_WEIGHTS, share: d.scoreShare, line: d.scoreLine });
/** The job's overall with these ratings, by the rule the API uses. */
const overallOf = (d: JobDetail, scores: YourScores) => overall(d.scoreDetail, scores, rulesOf(d), d.skillScore);

function ScoreRow({ d, k, mine, share, onSet, busy }: { d: JobDetail; k: BreakdownKey; mine: number | null; /** Percent of the overall, shown when it counts the skill match. */ share?: number; onSet?: (n: number | null) => void; busy: boolean }) {
  const n = useNoteSave(d, k);
  const raw = d.scoreDetail?.breakdown?.[k];
  // The stored value is the AI's own moved by the learned preferences (nets); 0 when none moved it.
  const s = d.scoreDetail;
  // What was learned moved the AI's number, not the match that stands in its place.
  const matched = k === 'skills' && d.skillScore != null;
  const net = !matched && raw != null && s?.learned && s.breakdown ? (nets(s.learned.adjustments, s.breakdown)[k] ?? 0) : 0;
  const before = net && raw != null ? Number((raw - net).toFixed(1)) : null;
  return (
    <ScoreRowLook label={criterionName(k)} ai={aiOf(d, k)} mine={mine} before={before} share={share} matched={matched} cols={5} onSet={onSet} busy={busy}
      reset={onSet ? () => onSet(null) : null} {...rowExtras(d, k, mine)} noteToggle={n.toggle} noteLine={n.line} li={{ onBlur: n.blur }} />
  );
}

/** Always computed from the criteria: the saved ratings, or while editing the draft's. */
function OverallBox({ d, scores, fromAi }: { d: JobDetail; scores: YourScores; /** The match failed or was never made. */ fromAi?: boolean }) {
  const eff = overallOf(d, scores);
  const byMatch = eff.by === 'match';
  // The struck number: the AI's weighted average of its own criteria, what the box shows with nothing of yours in it.
  const ai = effectiveScore(d.scoreDetail, {}, rulesOf(d).weights).score;
  const rated = BREAKDOWN_KEYS.some((k) => scores[k] != null);
  return (
    <div data-testid="overall" className="text-muted-foreground">
      <b className="text-base text-foreground tabular-nums">{eff.score == null ? '-' : f1(eff.score)}</b>{' '}
      {/* Compared as shown: the AI's 5.04 and a recomputed 5.0 both read 5.0. By the match the AI's average is not what yours replaced. */}
      {!byMatch && ai != null && eff.score != null && rated && f1(eff.score) !== f1(ai) && <s className="tabular-nums">{copy.yours.ai(f1(ai))}</s>}{' '}
      {eff.rated === BREAKDOWN_KEYS.length && <YoursBadge>{copy.yours.badge}</YoursBadge>}{' '}
      {!byMatch && fromAi && !eff.rated ? 'overall, from the AI.' : <>overall. <span>{byMatch ? `Skills count for ${Math.round(shares(d.scoreDetail, scores, rulesOf(d).weights, d.scoreShare!).skills!)}%.` : scoreCaption(eff)}</span></>}
      {/* What keeps the number down. */}
      {byMatch && eff.capped && <p className="mt-2 rounded-lg bg-new-soft px-3.5 py-2.5 font-semibold text-foreground">Score held at 2: it breaks one of your rules.</p>}
      {byMatch && !eff.capped && eff.held && <p className="mt-2">Kept under your line of {d.scoreLine}: {eff.held} is {f1(scores[eff.held] ?? d.scoreDetail!.breakdown![eff.held]!)}.</p>}
    </div>
  );
}

// Unsaved edits of the scores, by job, in memory: an edit waits with its job while you look elsewhere. Per query client, so it lives
// exactly as long as the app's data does.
const unsaved = new WeakMap<QueryClient, Map<number, YourScoresPatch>>();
/** Does the job hold an edit of its scores that was not saved? */
export const scoresNotSaved = (qc: QueryClient, id: number) => !!unsaved.get(qc)?.has(id);

/** A job held in Filtered for its score: your line, the way to the rules, and the move to the Inbox. `before`: the ratings an Undo puts back. */
export interface Filtered { line: number; onRules?: () => void; /** Called at the press; what it gives runs once the scores are saved. */
  onMove: () => (before: YourScoresPatch, sent: YourScoresPatch) => Promise<unknown> }

/** The score breakdown: locked until Edit scores, then a draft that only Save scores sends, all changes in one PUT. Cancel and Escape drop
 * the draft; leaving the job keeps it. */
function YourBreakdown({ d, filtered, fromAi }: { d: JobDetail; filtered?: Filtered; fromAi?: boolean }) {
  const saved = usePendingScores(d);
  const qc = useQueryClient();
  const drafts = unsaved.get(qc) ?? unsaved.set(qc, new Map()).get(qc)!;
  // A rule that caps the score at 2 does so whatever the criteria say, so no edit lifts it over a line above 2.
  const held = !!filtered && !!d.scoreDetail?.dealbreakersHit.length && !clearsLine(2, filtered.line);
  const [kept, setKept] = useState<YourScoresPatch | null>(() => drafts.get(d.id) ?? null); // null: locked
  const draft = held ? null : kept;
  const setDraft = (next: YourScoresPatch | null | ((m: YourScoresPatch | null) => YourScoresPatch | null)) => setKept((m) => {
    const n = typeof next === 'function' ? next(m) : next;
    if (n && Object.keys(n).length) drafts.set(d.id, n); else drafts.delete(d.id);
    return n;
  });
  const editing = draft !== null;
  const save = useSetScores(d.id, { silent: true });
  // A save and the move after it, out as one mutation under the job's key: every view of the job sees it, also one opened meanwhile.
  const outKey = ['score-save', d.id];
  const flow = useMutation({ mutationKey: outKey, mutationFn: (run: () => Promise<unknown>) => run() });
  const busy = useIsMutating({ mutationKey: outKey }) > 0;
  // Another view's save may have used up the draft this one holds.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) setKept(drafts.get(d.id) ?? null);
    wasBusy.current = busy;
  }, [busy]);
  const track = useLostSave();
  const scores = { ...saved, ...draft } as YourScores; // a null in the draft is a rating it clears
  for (const k of BREAKDOWN_KEYS) if (scores[k] == null) delete scores[k];
  const box = useRef<HTMLDivElement>(null);
  const pencil = useRef<HTMLButtonElement>(null);
  // Edit focuses the first slider; leaving it gives focus back to the pencil, unless the user has moved it out meanwhile.
  const was = useRef(editing); // a draft found waiting opens in Edit and takes no focus
  useEffect(() => {
    if (was.current === editing) return;
    was.current = editing;
    if (editing) box.current?.querySelector('input')?.focus();
    else if (focusLost(box.current) || box.current?.contains(document.activeElement)) pencil.current?.focus();
  }, [editing]);
  // The map too: a save can settle after this has gone, when setting state does nothing.
  const leave = () => { drafts.delete(d.id); setDraft(null); save.reset(); };
  const eff = overallOf(d, scores);
  const part: Partial<Record<BreakdownKey, number>> = eff.by === 'match' ? shares(d.scoreDetail, scores, rulesOf(d).weights, d.scoreShare!) : {};
  const clears = !!filtered && !held && clearsLine(eff.score, filtered.line);
  const send = () => {
    // Asked of the client, not this render: `busy` arrives a tick later, and a second press lands before it.
    if (qc.isMutating({ mutationKey: outKey })) return;
    const changed = draftChanges(d, draft ?? {}, saved);
    const before = Object.fromEntries(Object.keys(changed).map((k) => [k, saved[k as BreakdownKey] ?? null])) as YourScoresPatch;
    // Saved first, moved after: a failed save moves nothing.
    const move = clears ? filtered?.onMove() : undefined;
    const after = () => { leave(); return move?.(before, changed); };
    if (!Object.keys(changed).length) return clears ? flow.mutate(async () => after()) : leave();
    // mutateAsync: the box can be gone before it settles (sheet closed, Why collapsed), and then a toast must say it failed.
    const lost = track(`scores-${d.id}`, copy.yours.lostSaveError(jobInSentence(d)));
    flow.mutate(() => save.mutateAsync(changed).then(after, lost.failed));
  };
  const set = (k: BreakdownKey, n: number | null) => setDraft((m) => m && draftScore(m, k, n, aiOf(d, k), saved[k]));
  const backToAi = () => {
    box.current?.querySelector('input')?.focus(); // the link goes away with the last rating
    for (const k of BREAKDOWN_KEYS) set(k, null);
  };
  // A click's second (detail 2) lands on the button the first put there.
  const once = (on: () => void) => (e: React.MouseEvent) => { if (e.detail < 2) on(); };
  const own = editing && !busy;
  return (
    // data-own-escape: while editing, Escape drops the draft and the panel stays. With a save out it is the panel's again.
    <div ref={box} data-own-escape={own || undefined} onKeyDown={(e) => { if (own && e.key === 'Escape') leave(); }}>
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1 basis-48">
          <h3 className="text-sm font-semibold">Score breakdown</h3>
          <OverallBox d={d} scores={scores} fromAi={fromAi} />
        </div>
        {held ? null : editing ? (
          <span className="flex flex-wrap gap-2 @max-[500px]:w-full">
            <Button variant="outline" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[840px]:min-h-11 @max-[500px]:flex-1" disabled={busy} data-esc-cancel="" onClick={once(leave)}>Cancel</Button>
            <Button variant="outline" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[840px]:min-h-11 border-foreground/40 @max-[500px]:flex-1" disabled={busy} onClick={once(send)}>{clears ? 'Save and move to Inbox' : 'Save scores'}</Button>
          </span>
        ) : (
          <Button ref={pencil} variant="outline" className="h-9 compact:h-11" disabled={busy} onClick={once(() => setDraft({}))}><Pencil />Edit scores</Button>
        )}
      </div>
      {held && (
        <p className="mt-2 text-muted-foreground">
          Held at {eff.score != null && eff.score < 2 ? f1(eff.score) : 2} because the post breaks one of your rules, so changing scores would not bring it back. Use Move to Inbox if the rule is wrong here.
          {filtered.onRules && <> <Button variant="link" className="h-auto p-0 align-baseline underline max-[840px]:relative max-[840px]:after:absolute max-[840px]:after:inset-x-0 max-[840px]:after:-inset-y-3" onClick={filtered.onRules}>See the rules</Button></>}
        </p>
      )}
      {editing && filtered && (
        <p role="status" className={cn('mt-2 rounded-md px-3 py-2', clears ? 'bg-hi-soft text-hi' : 'bg-mid-soft text-mid')}>
          {eff.score == null ? '-' : f1(eff.score)} is {clears ? 'above' : 'still below'} your line of {filtered.line}.
        </p>
      )}
      <ul aria-label="Score breakdown" className="my-2 grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)_auto_auto_auto] gap-x-3 gap-y-1 @max-[400px]:gap-x-1">
        {BREAKDOWN_KEYS.map((k) => <ScoreRow key={k} d={d} k={k} mine={scores[k] ?? null} share={part[k]} onSet={editing ? (n) => set(k, n) : undefined} busy={busy} />)}
      </ul>
      {editing && (
        <p className="text-xs text-muted-foreground">
          {copy.yours.hint}{BREAKDOWN_KEYS.some((k) => scores[k] != null) && <> <Button variant="link" size="sm" className="h-auto p-0 text-xs" disabled={busy} onClick={backToAi}>{copy.yours.back}</Button></>}
        </p>
      )}
      {save.isError && <p role="alert" className="mt-2 rounded-md bg-lo-soft px-3 py-2 text-[13px] text-lo">{copy.yours.saveError}</p>}
    </div>
  );
}

/** A hand job the AI never scored, with a profile to score it against: its Why offers Score it, the one way to score it. */
export const handNoAi = (d: JobDetail) => d.byHand && !d.scoreDetail && !d.unscored && !d.noProfile;

export function Why({ d, onLearned, filtered, onSkills, onSkillsSettings }: { d: JobDetail; onLearned: () => void; filtered?: Filtered; onSkills?: () => void; onSkillsSettings?: () => void }) {
  const s = d.scoreDetail;
  const skills = useJobSkills(d).data;
  const state = skillsState(skills, d);
  const actions = useSkillActions(d, skills?.result?.limit ?? null);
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
  // The breakdown's own note says it where it shows (OverallBox).
  const eff = overallOf(d, d.yourScores);
  const heldShown = !!d.parse && eff.by === 'match' && eff.capped; // never by the match while matching
  // Each case named: a job none covers (a failed score run) has no line here.
  const lead = s ? null
    : d.unscored ? 'No score yet. Use Score again in the ⋯ menu to get one.'
    : d.noProfile ? 'Add your resume and preferences in Settings; every researched job then gets scored.'
    : handNoAi(d) && <>{copy.yours.handNoAi} {!d.progress && <Button variant="link" size="sm" className="h-auto p-0 underline compact:relative compact:after:absolute compact:after:inset-x-0 compact:after:-inset-y-3" onClick={scoreIt}>{copy.yours.scoreIt}</Button>}</>;
  return (
    <div ref={box} tabIndex={-1} data-home data-testid="why" className="outline-none" onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) keep.current = false; }}>
      {/* With no AI score the line says why, so it stays on top. */}
      {!s && lead && <p className="max-w-[66ch] text-base wrap-anywhere">{lead}</p>}
      {(state === 'waiting' || state === 'failed' || state === 'none') && <div className="mb-4 border-b pb-4"><Waits d={d} state={state} skills={skills!} /></div>}
      {d.matching ? <MatchingLine soon />
      // Rows only once the post is read: before that there is nothing to rate.
      : d.parse && <div className={s ? undefined : 'mt-4'}><YourBreakdown d={d} filtered={filtered} fromAi={state === 'failed' || state === 'none'} /></div>}
      {(state === 'result' || state === 'noSkills') && (
        <div className="mt-4 border-t pt-4">
          {state === 'noSkills' ? <p className="text-muted-foreground">{NO_SKILLS}</p> : <Requirements d={d} skills={skills!} actions={actions} onAll={onSkills} onSettings={onSkillsSettings} />}
        </div>
      )}
      {s && (
        <div className={cn((d.matching || d.parse) && 'mt-4 border-t pt-4')}>
          {s.rationale && <p className="max-w-[66ch] text-base wrap-anywhere">{s.rationale}</p>}
          {!!(s.strengths.length || s.gaps.length) && <div className="mt-6 grid grid-cols-2 gap-x-8 gap-y-4 @max-[600px]:grid-cols-[minmax(0,1fr)]"><List title="Strengths" items={s.strengths} icon={Check} tone="text-hi" /><List title="Gaps" items={s.gaps} icon={Minus} tone="text-mid" /></div>}
        </div>
      )}
      {!d.matching && <LearnedLine d={d} onLearned={onLearned} />}
      {s && d.profileVersion != null && d.scoredAt && <p className="mt-2 text-xs text-muted-foreground">Scored {shortDate(d.scoredAt)} against profile v{d.profileVersion}.</p>}
      {!heldShown && chips.length > 0 && <p className="mt-2 text-xs text-lo">{copy.yours.dealbreakerCapped(chips.join(', '))}</p>}
      {!!learnedTexts.length && <p className="mt-2 text-xs text-lo">{copy.yours.learnedCapped(learnedTexts.join(', '))}</p>}
    </div>
  );
}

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

/** "I know the company" and "Not the company?": a name box that researches the typed company. The server's 400 shows under it. */
export function KnowClient({ id, draft = 'company', label, link = false, hidden = false, className }: { id: number; /** Which of the job's two boxes: each keeps its own typed name. */ draft?: string; label: string; link?: boolean; /** No button now; a box already open stays, with what was typed. */ hidden?: boolean; className?: string }) {
  const key = `client-${id}-${draft}`;
  const { value: { name }, set, left } = useDraft(key, { name: '' });
  const [open, setOpen] = useState(left);
  const errId = useId();
  const run = useRun({ silent: true });
  const opener = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const saving = useSave(key, () => { setOpen(false); set('name', ''); });
  // Closing (Save, Cancel, Escape) gives focus back to the button that opened the box, which mounts again on close.
  useEffect(() => {
    if (!open && refocus.current) opener.current?.focus();
    refocus.current = false;
  }, [open]);
  if (!open) return hidden ? null : <Button ref={opener} size="sm" variant={link ? 'link' : 'outline'} className={cn(link ? 'h-auto max-w-full shrink p-0 text-left text-sm whitespace-normal underline compact:min-h-11' : 'h-auto min-h-9 max-w-full shrink whitespace-normal compact:min-h-11', className)} onClick={() => setOpen(true)}>{label}</Button>;
  const close = () => { saving.drop(); refocus.current = true; setOpen(false); set('name', ''); run.reset(); };
  const ready = !!name.trim() && !saving.busy;
  return (
    // A form, so Enter in the box saves; Escape anywhere in it cancels the box only (data-own-escape: the panel leaves that Escape alone).
    <form
      data-own-escape
      className="mt-2 grid w-full min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5"
      onSubmit={(e) => { e.preventDefault(); if (ready) saving.save(() => run.mutateAsync({ id, kind: 'research', client: name }), close); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); if (!saving.busy) close(); } }}
    >
      <div className="flex flex-wrap gap-1.5">
        <Input aria-label="Company name" placeholder="Company name" maxLength={120} readOnly={saving.busy} autoFocus={!left} value={name} aria-invalid={inputRefused(run.error) || undefined} aria-describedby={run.error ? errId : undefined} className="w-auto min-w-0 flex-1 basis-48" onChange={(e) => set('name', e.target.value)} />
        <Button type="submit" size="sm" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[840px]:min-h-11" disabled={!ready}>{saving.busy ? 'Saving...' : 'Save and research'}</Button>
        <Button type="button" size="sm" variant="ghost" className="h-9 max-[840px]:h-11" disabled={saving.busy} onClick={close}>Cancel</Button>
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

const BOX = 'rounded-lg bg-background p-4';

/** Who the client is, how sure that is and why. The way the job reached you is drawn only when an agency or a recruiter is in it. */
function ClientFacts({ d, client }: { d: JobDetail; client: Client }) {
  // A parse from before the chain has no posters; the server names the one the client search found (via), of no known kind.
  const posters = d.parse?.postedBy ?? d.via.map((name) => ({ name, kind: 'other' as const }));
  const site = siteName(d.url); // '' for a hand job with no link: no site chip
  // "Ladders → Ladders (agency)" says one thing twice: the site chip goes when it is the first poster.
  const chips = !posters.some((p) => p.kind === 'agency' || p.kind === 'recruiter') ? [] : [
    ...(!site || site.toLowerCase() === posters[0].name.toLowerCase() ? [] : [site]),
    ...posters.map((p) => (KIND[p.kind] ? `${p.name} (${KIND[p.kind]})` : p.name)), client.name,
  ];
  const sure = sureOf(client);
  return (
    <>
      <h3 className="text-sm font-semibold wrap-anywhere">The company: {client.name}</h3>
      {!!chips.length && <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <span className="text-muted-foreground">Found through</span>
        {chips.map((c, i) => (
          // Each arrow stays with the name after it, so a wrapped chain never ends a line on an arrow. A screen reader hears "to" instead
          // of the arrow. A long unbreakable name wraps inside itself.
          <span key={i} className="inline-flex max-w-full items-center gap-x-1.5">
            {i > 0 && <><span className="sr-only"> to </span><ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /></>}
            <span data-testid="chip" className={cn('min-w-0 break-words', i === chips.length - 1 && 'font-semibold')}>{c}</span>
          </span>
        ))}
      </div>}
      <div className="mt-1">
        {client.why && <Clamp text={client.why} />}
        {sure && <> <b>{sure}.</b></>}
      </div>
      {!!client.evidence?.length && <div className="mt-1 flex flex-wrap gap-x-2">{client.evidence.map((u) => <WebLink key={u} u={u} />)}</div>}
    </>
  );
}

export function Company({ d, onResearch }: { d: JobDetail; /** A research can be asked for here (not on a stopped copy). */ onResearch?: boolean }) {
  const c = d.companyResearch;
  const run = useRun();
  const r = c?.research;
  // A research run with nothing to show yet: its running text. Over shown research, the research stays (the run shows above the sections).
  const loading = d.progress?.step === 3 && !r;
  const research = (intent?: 'refresh') => run.mutate({ id: d.id, kind: 'research', ...(intent && { intent }) });
  // The newest research found no client (searchedAt, its finish time). (A live research run shows skeleton lines instead, but it never
  // coexists with the research failure that would offer a second button.)
  const searched = loading ? undefined : c?.searchedAt;
  // The chain pairs the client with the post it was found for: research from before a re-read is shown without it.
  // A searched client shows how it was found even on an old parse with no posters.
  const boxed = !loading && !searched && c?.client && c.sinceRead && (!!d.parse?.postedBy?.length || c.client.how === 'search') ? c.client : null;
  const named = !!(c?.client?.name ?? r?.name);
  // Never researched, skipped, or failed (the failure and its Try again are above the tabs).
  const none = !r && !c?.refreshError && (
    <div>
      <h3 className="text-sm font-semibold">Not researched yet</h3>
      <p className="mt-1 text-muted-foreground">
        {d.error?.run === 'research' ? 'The research did not finish. Try again above.' : d.researchSkipped ? 'The quick check skipped this company. You can still research it.' : 'Research adds pay on other sites, culture, work and life, leadership and outlook.'}
      </p>
      {onResearch && !d.error && !d.progress && <Button variant="outline" className="mt-3 h-auto min-h-9 max-w-full shrink whitespace-normal compact:min-h-11" disabled={run.isPending} onClick={() => research()}>Research this company</Button>}
    </div>
  );
  const stale = !!r?.stale;
  const older = `older than ${RESEARCH_TTL_DAYS} days`;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      {loading && d.progress && <div><Loading progress={d.progress} /><InsightsSkeleton /></div>}
      {/* Always this one element with the name box at this one place in it: a refetch that moves the client in or out of the box (a re-read,
          a new search) keeps what was typed and the focus. */}
      <div data-testid={boxed ? 'chain' : undefined} className={cn('min-w-0 empty:hidden has-[>div:only-child:empty]:hidden', (boxed || searched) && BOX)}>
        {boxed && <ClientFacts d={d} client={boxed} />}
        {searched && (
          <>
            <h3 className="text-sm font-semibold">The company is not named</h3>
            {c?.why && <div className="mt-1"><Clamp text={c.why} /></div>}
            <p className="mt-1 text-muted-foreground">Searched {shortDate(searched)}.</p>
          </>
        )}
        {(c?.searchedAt || named) && (
          <div className={cn('flex min-w-0 flex-wrap items-center gap-2', (boxed || searched) && 'mt-3', 'empty:hidden')}>
            <KnowClient id={d.id} label={c?.searchedAt ? 'I know the company' : 'Not the company?'} link={!boxed && !searched} hidden={loading} />
            {searched && <Button size="sm" variant="outline" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[840px]:min-h-11" disabled={run.isPending} onClick={() => research()}>Search again</Button>}
          </div>
        )}
      </div>
      {!loading && !searched && (
        <>
          {r && (
            // Inline flow, not a flex row: Refresh follows the text's last line instead of dropping to a line of its own.
            <div className="leading-7 text-muted-foreground">
              <span>
                Researched {shortDate(r.researchedAt)} for {r.forJob ? `another job (${otherJob(r.forJob, d)})` : 'this job'} ·{' '}
                {stale ? <span className="text-mid">{older}</span> : `kept until ${shortDate(r.keptUntil)}`}
              </span>{' '}
              <Button variant="link" className="h-auto p-0 align-baseline underline aria-disabled:no-underline compact:relative compact:after:absolute compact:after:-inset-x-1 compact:after:-inset-y-3" disabled={d.progress?.step === 3 || c?.refreshing || run.isPending} onClick={() => research('refresh')}>{c?.refreshing ? 'Refreshing…' : 'Refresh'}</Button>
            </div>
          )}
          {c?.refreshing && stale && r && (
            <p className="rounded-md bg-mid-soft px-3 py-2 text-mid">This research is from {shortDate(r.researchedAt)}, {older}. Refreshing now; it is shown until the new one is ready.</p>
          )}
          {c?.refreshError && (
            <div className="flex flex-wrap items-center gap-2 rounded-md bg-mid-soft px-3 py-2 text-mid">
              <span className="min-w-0 flex-1">Refresh failed: {c.refreshError.message.trim().replace(/\.+$/, '')}.{r && ` Showing the research from ${shortDate(r.researchedAt)}.`}</span>
              <Button variant="outline" className="h-9 text-foreground max-[840px]:h-11" disabled={run.isPending} onClick={() => research('refresh')}>Retry</Button>
            </div>
          )}
          {r ? <Insights d={d} r={r} onRerun={() => research('refresh')} /> : none}
        </>
      )}
    </div>
  );
}

export function Description({ d, onCompare, onMine }: { d: JobDetail } & Pick<React.ComponentProps<typeof OtherPosts>, 'onCompare' | 'onMine'>) {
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
      <OtherPosts d={d} onCompare={onCompare} onMine={onMine} />
      {p ? <p className="mt-2 whitespace-pre-line">{(p.description ?? '').trim() ? p.description : copy.notListed}</p> : <p>Not read yet.</p>}
      {!!p?.benefits.length && <p className="mt-2"><b>Benefits listed:</b> {p.benefits.join(', ')}</p>}
    </>
  );
}

/** `onSent`: shows the resume that went out with a move (backlog 249). */
export function Timeline({ d, onSent }: { d: JobDetail; onSent?: () => void }) {
  return (
    <ul className="my-1">
      {d.timeline.map((e, i) => (
        <li key={i} className="flex flex-row-reverse items-baseline gap-3 py-1">
          <time className="shrink-0 text-muted-foreground">{shortDate(e.at)}</time>
          {/* "duplicate" is the app's word on the move of a copy (yours with "Same job", or the AI's), never shown. */}
          <span className="min-w-0 flex-1 wrap-anywhere">
            {e.closed ? (e.note ?? copy.closedPost.group)
              : e.toStatus === 'done' && e.note === 'duplicate' ? 'Same job as another'
              : <>{e.fromStatus ? `Moved to ${statusLabel(e.toStatus)}` : d.byHand ? copy.addedByHand : copy.linkAdded}{e.outcome && ` (${e.outcome === 'Abandoned' ? (e === d.timeline.filter((x) => x.toStatus === 'done').at(-1) ? outcomeWord({ ...d, outcome: e.outcome }) || 'Set aside' : 'Passed') : e.outcome})`}{e.note && `: ${e.note}`}</>}
            {e.resumeSent && onSent && <> <Button variant="link" className="h-auto p-0 px-1 underline compact:min-h-11" onClick={onSent}>See what you sent</Button></>}
          </span>
        </li>
      ))}
    </ul>
  );
}

const NOTES_DEBOUNCE_MS = 600;
const awaited = new WeakMap<QueryClient, Map<string, () => void>>();
/** Notes alone are sent again by themselves: `send` runs once, when the connection is back. A later call for a key takes the place of the one before. */
function whenBack(qc: QueryClient, key: string, send: () => void) {
  const all = awaited.get(qc) ?? awaited.set(qc, new Map()).get(qc)!;
  all.get(key)?.();
  const off = onlineManager.subscribe((online) => { if (online) { off(); all.delete(key); send(); } });
  all.set(key, off);
}
// Saves 600 ms after the last keystroke. An edit still waiting when the box unmounts (the job's view closed) is saved then.
export function Notes({ id, initial }: { id: number; initial: string }) {
  const waiting = useDrafts<string>(); // what is not saved yet, kept until a save lands: the hand-added job's Undo reads it
  // `refused`: a save of what waits failed. `base`: the stored note the waiting words were typed over. `lost`: the last words sent that
  // got no answer. `clash`: another note is stored now, so nothing is sent until the person says which one stays. `asked`: the press of
  // "Use the other" that is still being read; any later answer to the question takes its place.
  const key = `notes:${id}`, refused = `refused:${key}`, base = `base:${key}`, clash = `clash:${key}`, lost = `lost:${key}`, asked = `asked:${key}`;
  const [text, setText] = useState(() => {
    const mine = waiting.get(key);
    if (mine === undefined) waiting.set(base, initial);
    return mine ?? initial;
  });
  const patch = usePatchJob({ silent: true }, { id: key }); // its refusal is told below
  const qc = useQueryClient();
  const mounted = useMounted();
  const box = useRef<HTMLTextAreaElement>(null);
  const [, redraw] = useState(0);
  // Draws this box again as a save of this job's note settles, whichever box sent it.
  useMutationState({ filters: { predicate: (m) => { const v = m.state.variables as { id?: number; notes?: string } | undefined; return v?.id === id && v.notes !== undefined; } }, select: (m) => m.state.status });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const dirty = useRef<string | null>(null);
  const out = useRef<string | null>(null); // the words of the save this box has out
  const behind = useRef(false); // the stored note changed while this box had focus
  const online = useSyncExternalStore((f) => onlineManager.subscribe(f), () => onlineManager.isOnline());
  const stored = (notes: string) => {
    waiting.set(base, notes);
    waiting.delete(lost);
    waiting.delete(clash); // what is stored is ours now: nothing to ask
    qc.setQueryData<JobDetail>(['job', id], (d) => d && { ...d, notes }); // a box opened before the refetch starts from this
  };
  /** The waiting words are stored or given up. */
  const settled = () => { waiting.delete(key); waiting.delete(refused); holdUnload(key, false); };
  /** `mine`: over whatever is stored. */
  const put = (sent: string, mine = false) => {
    out.current = sent;
    let from: string | undefined;
    const was = { get: () => (from = mine ? undefined : waiting.get(base)), unanswered: () => waiting.get(lost), lost: (words: string) => waiting.set(lost, words), set: stored };
    // mutateAsync: it settles though the box has gone. Words typed since stay marked, and so do refused ones.
    void patch.mutateAsync({ id, notes: sent, was }).then(
      () => { out.current = null; if (waiting.get(key) === sent) settled(); },
      (e: Error) => {
        out.current = null;
        const changed = e instanceof ApiError && e.status === 409;
        if (changed && waiting.get(base) !== from) return; // about a note that has since been replaced
        if (changed) waiting.set(clash, '');
        if (changed || waiting.get(key) === sent) waiting.set(refused, sent);
        if (!onlineManager.isOnline()) whenBack(qc, key, () => save.current());
        if (!changed || !mounted.current) toast.error(e.message); // the box itself asks about a changed note
      },
    );
  };
  const save = useRef(() => undefined as void);
  save.current = () => {
    clearTimeout(timer.current);
    // Nothing new typed: refused words go again, unless they are on their way.
    const sent = dirty.current ?? (waiting.has(refused) && waiting.get(key) !== out.current ? waiting.get(key) ?? null : null);
    dirty.current = null;
    if (sent !== null && !waiting.has(clash)) put(sent);
  };
  useEffect(() => () => save.current(), []);
  // A box with nothing of its own shows what is stored; one with focus is not redrawn under the person, only once focus has left.
  const follow = () => {
    behind.current = false;
    if (waiting.has(key)) return;
    if (document.activeElement === box.current) { behind.current = true; return; }
    waiting.set(base, initial);
    setText(initial);
  };
  useEffect(follow, [initial]);
  const useMine = () => {
    const mine = waiting.get(key);
    waiting.delete(clash);
    waiting.delete(asked);
    clearTimeout(timer.current);
    dirty.current = null;
    if (mine !== undefined) put(mine, true);
    box.current?.focus();
    redraw((n) => n + 1);
  };
  const useTheirs = () => {
    const mine = waiting.get(key), press = String(Math.random());
    waiting.set(asked, press);
    void api<JobDetail>('GET', `jobs/${id}`).then(({ notes }) => {
      // Changes nothing once the question was answered otherwise, words were typed since the press, or this box has gone.
      if (!mounted.current || waiting.get(asked) !== press || waiting.get(key) !== mine) return;
      clearTimeout(timer.current);
      dirty.current = null;
      waiting.delete(clash);
      settled();
      stored(notes);
      setText(notes);
      box.current?.focus();
      redraw((n) => n + 1);
    }, (e: Error) => toast.error(e.message));
  };
  return (
    <>
      <Textarea
        ref={box} aria-label="Notes" rows={3} value={text} placeholder="Anything you want to remember about this job"
        onChange={(e) => { setText(e.target.value); dirty.current = e.target.value; waiting.set(key, e.target.value); holdUnload(key, true); clearTimeout(timer.current); timer.current = setTimeout(() => save.current(), NOTES_DEBOUNCE_MS); }}
        onBlur={() => { if (waiting.has(refused)) save.current(); else if (behind.current) follow(); }} // another tab of the job keeps this box drawn
      />
      {waiting.has(clash) ? (
        <div className="mt-1 text-sm text-mid">
          <p role="alert">{copy.notesClash}</p>
          <div className="mt-1 flex flex-wrap gap-2">
            <Button type="button" variant="outline" className={CONTROL} onClick={useMine}>Use mine</Button>
            <Button type="button" variant="outline" className={CONTROL} onClick={useTheirs}>Use the other</Button>
          </div>
        </div>
      ) : (waiting.has(refused) || (!online && waiting.has(key))) && <p role="alert" className="mt-1 text-sm text-mid">Not saved. It is sent again when you type or leave.</p>}
    </>
  );
}
