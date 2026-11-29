import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, RotateCcw, X } from 'lucide-react';
import { columnLabel, statusLabel } from '@/features/shared/MetaLine';
import { YoursBadge } from '@/features/shared/RatedBadge';
import { tier } from '@/features/shared/ScoreTile';
import { BREAKDOWN_KEYS, copy, effectiveScore, hasRatings, leadingUrl, nets, RESEARCH_TTL_DAYS, SCORE_LABEL, scoreCaption, TOPIC_GROUPS, type Client, type CompanyView, type Fact, type JobDetail, type JobRef, type ScoreKey, type YourScores } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useBackToAi, useLostSave, usePatchJob, usePendingScores, useRun, useSetScores } from '@/api/hooks';
import { jobInSentence, shortDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { focusLost } from '@/lib/return-focus';
import { LearnedLine } from './LearnedLine';

export const SECTIONS = ['why', 'rounds', 'jd', 'company', 'timeline', 'notes'] as const;
export type SectionKey = (typeof SECTIONS)[number];

export function Section({ title, badge, summary, closed, onToggle, children }: { title: string; /** Beside the title, outside its text. */ badge?: React.ReactNode; summary?: string; closed: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <Collapsible open={!closed} onOpenChange={onToggle} className="border-b">
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 pt-3.5 pb-2.5 text-sm font-semibold">
        <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
        <span data-testid="section-title" className="shrink-0">{title}</span>
        {badge}
        <span title={summary} className="ml-auto min-w-0 truncate text-xs font-normal text-muted-foreground">{summary}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="pb-4">{children}</CollapsibleContent>
    </Collapsible>
  );
}

// An empty list shows no heading: a bare "Gaps" reads as gaps left out.
const List = ({ title, items }: { title: string; items: string[] }) => !!items.length && (
  <div><b className="text-xs">{title}</b><ul className="my-1 list-disc pl-[18px]">{items.map((x) => <li key={x}>{x}</li>)}</ul></div>
);

const FILL = { hi: 'bg-hi', mid: 'bg-mid', lo: 'bg-lo' } as const;
const f1 = (n: number) => n.toFixed(1);
const UNDO_MS = 6000; // as long as the house's Undo toasts (useArchive)

/** Set's rule for typed text: empty is null (nothing to set); plain decimals round to a whole number, which must be 0-10; anything else is
 * 'bad'. Plain decimals only: Number() would take 0x5, 1e1 and 5. as numbers. */
export function parseScore(text: string): number | null | 'bad' {
  const t = text.trim();
  if (!t) return null;
  if (!/^\d+(\.\d+)?$/.test(t)) return 'bad';
  const n = Math.round(Number(t));
  return n > 10 ? 'bad' : n;
}

/** The inline score box: Enter or Set sends the typed value rounded to a whole number, empty closes it, × or Escape cancels. With `onText`
 * the caller sees each keystroke, and the invalid line shows as the user types, not only on Set. */
export function ScoreEditor({ label, value, onSet, onClose, onText, closeLabel = 'Cancel' }: { label: string; value: number | null; onSet: (n: number) => void; onClose: () => void; onText?: (text: string) => void; closeLabel?: string }) {
  const [text, setText] = useState(value == null ? '' : String(value));
  const [tried, setTried] = useState(false);
  const bad = onText ? parseScore(text) === 'bad' : tried;
  const submit = () => {
    const n = parseScore(text);
    if (n === null) return onClose();
    if (n === 'bad') return setTried(true);
    onClose();
    onSet(n);
  };
  return (
    <>
      {/* data-own-escape: Escape cancels the box only; the panel leaves it alone. */}
      <form data-own-escape className="inline-flex items-center justify-end gap-1" onSubmit={(e) => { e.preventDefault(); submit(); }} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
        {/* Text, not number: a number box empties "abc" before it can be refused. */}
        <Input aria-label={label} aria-invalid={bad} inputMode="decimal" autoFocus value={text} onFocus={(e) => e.currentTarget.select()} className="h-7 w-14 px-1.5 text-[13px]" onChange={(e) => { setText(e.target.value); setTried(false); onText?.(e.target.value); }} />
        <Button type="submit" size="sm" className="h-7">Set</Button>
        <Button type="button" size="sm" variant="ghost" className="h-7 px-1.5 text-muted-foreground" aria-label={closeLabel} onClick={onClose}><X className="size-3.5" /></Button>
      </form>
      {bad && <p role="alert" className="col-span-full basis-full text-right text-xs text-lo">{copy.yours.invalid}</p>}
    </>
  );
}

/** One score's own save (6a F1): what it is sending, whether that failed, and its status or alert line in the Why's status slot.
 * `changed` counts every change and returns the count; `backAt` is the count when the newest Back that succeeded was pressed. */
function useScoreSave(d: JobDetail, k: ScoreKey, slot: HTMLElement | null, changed: () => number, backAt: number) {
  const m = useSetScores(d.id, { silent: true });
  const track = useLostSave();
  const [editing, setEditing] = useState(false);
  const box = useRef<HTMLDivElement & HTMLLIElement>(null);
  // Set by a save or the editor closing here. The control under focus (the editor, ↺, Clear, Retry, a redrawn value) can go away in any
  // later render, as the save starts, settles or refetches; until focus moves out of this box, focus left on nothing goes to its first
  // button. Moving focus renders nothing, so `blur` (on the box) notices it; a control going away blurs to nothing and keeps it.
  const keep = useRef(false);
  useEffect(() => { if (keep.current && focusLost(box.current)) box.current?.querySelector('button')?.focus(); });
  // A Set made before a Back that succeeded: Back cleared it on the server, so its Retry would put back what the user asked to clear. One
  // made after Back keeps its failure (it may fail before this runs).
  const at = useRef(0);
  useEffect(() => { if (at.current <= backAt) m.reset(); }, [backAt]); // eslint-disable-line react-hooks/exhaustive-deps -- only when Back succeeds
  const sent = m.variables?.[k];
  // mutateAsync: mutate's callbacks never fire once the row is gone (panel closed, Why collapsed), and then a toast must say it failed.
  // A later save of this score replaces an earlier one's failure.
  const save = (v: number | null) => {
    keep.current = true;
    at.current = changed();
    const t = track(`scores-${d.id}-${k}`, typeof v === 'number' ? copy.yours.lostError(v, SCORE_LABEL[k], jobInSentence(d)) : copy.yours.lostResetError(SCORE_LABEL[k], jobInSentence(d)));
    m.mutateAsync({ [k]: v }).catch(t.failed);
  };
  // A failed Set shows "Not saved" and Retry; a failed reset (null) keeps the value it could not clear and says so.
  const failed = m.isError && typeof sent === 'number' ? sent : null;
  const line = m.isPending
    ? <p role="status" className="mt-1 text-xs text-muted-foreground">{copy.yours.saving(SCORE_LABEL[k])}</p>
    : m.isError && <p role="alert" className="mt-2 rounded-md bg-lo-soft px-3 py-2 text-[13px] text-lo">{typeof sent === 'number' ? copy.yours.error(sent, SCORE_LABEL[k], d.yourScores[k], k === 'overall' && effectiveScore(d.scoreDetail, d.yourScores).working.kind !== 'ai') : copy.yours.resetError(SCORE_LABEL[k])}</p>;
  return {
    saving: m.isPending, sent, editing, box,
    notSaved: failed != null && <NotSaved n={failed} retry={() => save(failed)} />,
    blur: (e: React.FocusEvent) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) keep.current = false; },
    save,
    open: () => setEditing(true),
    close: () => { keep.current = true; setEditing(false); },
    line: slot && line ? createPortal(line, slot) : null,
  };
}

const NotSaved = ({ n, retry }: { n: number; retry: () => void }) => (
  <span className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
    <span className="text-lo">{copy.yours.notSaved}</span>
    <Button size="sm" variant="outline" className="h-7" onClick={retry}>{copy.yours.retry(n)}</Button>
  </span>
);

/** A criterion row's accessible name: the number alone does not say which criterion, whose score or what a click does (`act`).
 * `before`: the AI's own value, when learned preferences moved it to `ai`. */
export function rowName(label: string, mine: number | null, ai: number | null, before: number | null = null): { act: string; name: string } {
  const act = mine != null ? `Change your ${label} score` : ai != null ? `Set your own ${label} score` : `Rate ${label} yourself`;
  const aiText = ai != null && `AI ${f1(ai)}${before != null ? `, adjusted from ${f1(before)} by your ratings` : ''}`;
  return { act, name: `${label}: ${mine != null ? `yours ${mine}${ai != null ? `, AI ${f1(ai)}` : ''}` : aiText || 'no score yet'}. ${act}` };
}

/** A criterion row's bar: the shown score, with a tick at the AI's when yours differs. */
export const ScoreBar = ({ shown, mine, ai }: { shown: number | null; mine: number | null; ai: number | null }) => (
  <div className="relative h-1.5 rounded-sm bg-muted" aria-hidden>
    {shown != null && <div data-testid="bar" className={cn('h-full rounded-sm', FILL[tier(shown)])} style={{ width: `${Math.round(shown * 10)}%` }} />}
    {/* Laid along the bar less the tick's own width, so a tick at 10 ends at the bar's end, not 2 px past it. */}
    {mine != null && ai != null && mine !== ai && <span className="absolute inset-y-0 right-0.5 left-0"><span data-testid="aimark" title={`AI's ${f1(ai)}`} className="absolute -top-[3px] h-3 w-0.5 bg-muted-foreground opacity-70" style={{ left: `${ai * 10}%` }} /></span>}
  </div>
);

/** A criterion row as drawn, shared by the detail panel (each Set saves) and the rejected card's editor (each Set writes a draft).
 * `editor` stands in the value cell while its box is open; `reset` offers ↺ (hidden while saving); `notSaved` replaces the cell. */
export function ScoreRowLook({ label, ai, mine, before = null, onOpen, editor, saving = false, reset, undo, resetTitle = `Back to the AI's ${label}`, notSaved, line, li }: {
  label: string; ai: number | null; mine: number | null; before?: number | null; onOpen: () => void; editor: React.ReactNode; saving?: boolean;
  reset?: (() => void) | null; /** On a row showing the AI's value: puts back what a draft cleared (the card's; the panel saves at once). */ undo?: (() => void) | null; resetTitle?: string; notSaved?: React.ReactNode; line?: React.ReactNode; li?: React.ComponentProps<'li'>;
}) {
  const shown = mine ?? ai;
  const { act, name } = rowName(label, mine, ai, before);
  const valueBtn = (text: React.ReactNode) => <button type="button" data-value aria-label={name} title={act} className="cursor-pointer rounded border border-dashed border-transparent px-1 hover:border-border" onClick={onOpen}>{text}</button>;
  let cell: React.ReactNode;
  if (notSaved) cell = notSaved;
  else if (mine != null) cell = (
    <span className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
      {ai != null && <s title="AI's score" className="text-muted-foreground"><span className="sr-only">AI </span>{f1(ai)}</s>}
      {valueBtn(<b>{mine}</b>)}
      <YoursBadge>{saving ? copy.yours.savingBadge : copy.yours.badge}</YoursBadge>
      {reset && !saving && <Button size="sm" variant="ghost" className="size-6 p-0 text-muted-foreground" title={resetTitle} aria-label={`Reset ${label}`} onClick={reset}><RotateCcw className="size-3.5" /></Button>}
    </span>
  );
  else cell = <span className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">{before != null && <s className="text-muted-foreground"><span className="sr-only">Before your ratings </span>{f1(before)}</s>}{valueBtn(ai != null ? f1(ai) : <span className="text-muted-foreground">rate</span>)}{saving && <YoursBadge>{copy.yours.savingBadge}</YoursBadge>}{undo && <Button size="sm" variant="ghost" className="size-6 p-0 text-muted-foreground" title={resetTitle} aria-label={`Reset ${label}`} onClick={undo}><RotateCcw className="size-3.5" /></Button>}</span>;
  return (
    <li {...li} className="col-span-3 grid min-h-[26px] grid-cols-subgrid items-center gap-y-1 text-[12.5px]">
      <span className="text-muted-foreground">{label}</span>
      <ScoreBar shown={shown} mine={mine} ai={ai} />
      {/* The editor sits straight in the row's grid, so its invalid line takes a row of its own under the bar. */}
      {editor ?? <span className="text-right tabular-nums">{cell}</span>}
      {line}
    </li>
  );
}

function ScoreRow({ d, k, scores, slot, changed, backAt }: { d: JobDetail; k: (typeof BREAKDOWN_KEYS)[number]; scores: YourScores; slot: HTMLElement | null; changed: () => number; backAt: number }) {
  const x = useScoreSave(d, k, slot, changed, backAt);
  const label = SCORE_LABEL[k];
  const raw = d.scoreDetail?.breakdown?.[k];
  const ai = raw == null ? null : Number(raw.toFixed(1)); // band, width and tick from what is displayed, as on the score tile
  // The stored value is the AI's own moved by the learned preferences (nets); 0 when none moved it.
  const s = d.scoreDetail;
  const net = raw != null && s?.learned && s.breakdown ? (nets(s.learned.adjustments, s.breakdown)[k] ?? 0) : 0;
  const before = net && raw != null ? Number((raw - net).toFixed(1)) : null;
  // A value equal to the AI's is no rating (it would only show "+0"): it clears yours, or does nothing when you have none.
  // What the job shows (usePendingScores): the value being sent while saving (a reset shows the AI's), else the saved one.
  const mine = scores[k] ?? null;
  return (
    <ScoreRowLook label={label} ai={ai} mine={mine} before={before} onOpen={x.open} saving={x.saving} reset={() => x.save(null)} notSaved={x.notSaved} line={x.line}
      li={{ ref: x.box, onBlur: x.blur }} editor={x.editing ? <ScoreEditor label={`Your ${label} score`} value={mine ?? ai} onSet={(n) => { if (n !== ai) x.save(n); else if (mine != null) x.save(null); }} onClose={x.close} /> : null} />
  );
}

function OverallBox({ d, scores, slot, changed, backAt }: { d: JobDetail; scores: YourScores; slot: HTMLElement | null; changed: () => number; backAt: number }) {
  const x = useScoreSave(d, 'overall', slot, changed, backAt);
  const mine = scores.overall ?? null;
  const eff = effectiveScore(d.scoreDetail, scores);
  const ai = d.scoreDetail?.score;
  return (
    <div ref={x.box} onBlur={x.blur} data-testid="overall" className="my-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-muted px-2.5 py-2 text-[13px]">
      <span>Overall</span>
      <span className="text-xl font-bold tabular-nums">{eff.score == null ? '-' : f1(eff.score)}</span>
      {/* Compared as shown: the AI's 5.04 and a recomputed 5.0 both read 5.0. */}
      {ai != null && eff.score != null && f1(eff.score) !== f1(ai) && <s className="text-muted-foreground">{copy.yours.ai(f1(ai))}</s>}
      {x.saving && <YoursBadge>{copy.yours.savingBadge}</YoursBadge>}
      {x.editing ? <ScoreEditor label="Your overall" value={mine ?? eff.score} onSet={(n) => { if (ai == null || n !== Number(ai.toFixed(1)) || BREAKDOWN_KEYS.some((k) => scores[k] != null)) x.save(n); else if (mine != null) x.save(null); }} onClose={x.close} /> : x.notSaved || (
        <Button size="sm" variant="outline" className="h-7 bg-background" onClick={x.open}>{mine != null ? copy.yours.changeOverall : copy.yours.setOverall}</Button>
      )}
      {mine != null && !x.editing && <Button size="sm" variant="link" className="h-auto p-0 text-[13px]" onClick={() => x.save(null)}>{copy.yours.clearOverall}</Button>}
      <span className="basis-full text-xs text-muted-foreground">{scoreCaption(eff)}</span>
      {x.line}
    </div>
  );
}

/** The fit breakdown with your own scores set inline (C1): the overall box, the five rows, the hint, and each save's status line. */
function YourBreakdown({ d, rated }: { d: JobDetail; rated: boolean }) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const back = useBackToAi(d.id);
  const track = useLostSave();
  const scores = usePendingScores(d);
  const undo = useSetScores(d.id); // not silent: a failed Undo toasts from the MutationCache
  const list = useRef<HTMLUListElement>(null);
  const undoBtn = useRef<HTMLButtonElement>(null);
  // In the panel, not a sonner toast: the modal sheet traps focus and hides the app root, so a toast's Undo is out of keyboard and
  // screen-reader reach. `cleared` is what Undo puts back.
  const [cleared, setCleared] = useState<YourScores | null>(null);
  const [backAt, setBackAt] = useState(0);
  // Undo must never overwrite a change made after Back (I11): a change takes Undo away, and one made while Back is out means none shows.
  const changes = useRef(0);
  // `bump`: every change re-renders this box in the render the save starts in, so the rows and the overall read the new pending scores
  // there; react-query tells this hook only on its next tick, a frame of the old value beside "saving…".
  const [, bump] = useState(0);
  const changed = () => { setCleared(null); bump((n) => n + 1); if (back.isError) back.reset(); return ++changes.current; }; // reset only a finished failure: reset detaches the observer from a Back still out
  const goBack = () => {
    const at = changes.current;
    const t = track(`scores-${d.id}-back`, copy.yours.lostBackError(jobInSentence(d)));
    // mutateAsync: a second press replaces mutate's callbacks, which would lose the first press's Undo.
    back.mutateAsync().then((was) => {
      setBackAt(at); // null too: it found nothing to clear, so a Set made before it failed and its Retry must not put it back
      if (was && at === changes.current) setCleared(was);
    }, t.failed);
  };
  useEffect(() => {
    if (!cleared) return;
    const t = setTimeout(() => setCleared(null), UNDO_MS);
    return () => clearTimeout(t);
  }, [cleared]);
  // Focus still on the Back link, or left on nothing (the link or Undo went away under it: the body, or the panel, where Radix's focus
  // trap puts it; in Chrome that can land after this effect) goes to Undo while it shows, else to the first score. Focus the user put
  // somewhere else stays there.
  const backLink = useRef<HTMLButtonElement>(null);
  const shown = useRef(false);
  useEffect(() => {
    const lost = focusLost(list.current) || document.activeElement === backLink.current;
    if (cleared) { shown.current = true; if (lost) undoBtn.current?.focus(); }
    else if (shown.current) { shown.current = false; if (lost) list.current?.querySelector('button')?.focus(); }
  }, [cleared]);
  return (
    <>
      <OverallBox d={d} scores={scores} slot={slot} changed={changed} backAt={backAt} />
      <ul ref={list} aria-label="Fit breakdown" className="my-2 grid grid-cols-[64px_minmax(0,1fr)_auto] gap-x-2 gap-y-1.5">{BREAKDOWN_KEYS.map((k) => <ScoreRow key={k} d={d} k={k} scores={scores} slot={slot} changed={changed} backAt={backAt} />)}</ul>
      <p className="text-xs text-muted-foreground">
        {copy.yours.hint}{rated && <> <Button ref={backLink} variant="link" size="sm" className="h-auto p-0 text-xs" onClick={goBack}>{copy.yours.back}</Button></>}
      </p>
      {/* The prototype's order: saving and save errors (the slot), the Back error, then Undo. */}
      <div ref={setSlot} />
      {back.isError && <p role="alert" className="mt-2 rounded-md bg-lo-soft px-3 py-2 text-[13px] text-lo">{copy.yours.backError}</p>}
      {/* Mounted empty: a status region inserted already filled is skipped by some screen readers. */}
      <div role="status" data-testid="undo-line">
        {cleared && (
          <div className="mt-2 inline-flex items-center gap-3 rounded-md bg-foreground px-3 py-2 text-[13px] text-background">
            {copy.yours.backToast}
            <Button ref={undoBtn} variant="link" size="sm" className="h-auto p-0 text-[13px] text-background underline" onClick={() => { undo.mutate({ ...cleared, source: 'undo' }); setCleared(null); }}>{copy.yours.undo}</Button>
          </div>
        )}
      </div>
    </>
  );
}

/** A hand job the AI never scored, with a profile to score it against: its Why offers Score it, the one way to score it. */
export const handNoAi = (d: JobDetail) => d.byHand && !d.scoreDetail && !d.unscored && !d.noProfile;

export function Why({ d, onLearned }: { d: JobDetail; onLearned: () => void }) {
  const s = d.scoreDetail;
  const run = useRun();
  const rated = hasRatings(d.yourScores);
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
  // Each case named: a job none covers (a failed score run) has no line here.
  const lead = s ? s.rationale
    : d.unscored ? 'No score yet. Re-score to get one.'
    : d.noProfile ? 'Add your resume and preferences on the Profile page; every researched job then gets scored.'
    : handNoAi(d) && <>{copy.yours.handNoAi} {!d.progress && <Button variant="link" size="sm" className="h-auto p-0 underline" onClick={scoreIt}>{copy.yours.scoreIt}</Button>}</>;
  return (
    <div ref={box} tabIndex={-1} data-testid="why" className="outline-none" onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) keep.current = false; }}>
      {lead && <p>{lead}</p>}
      <LearnedLine d={d} onLearned={onLearned} />
      {/* Rows only once the post is read: before that there is nothing to rate. */}
      {d.parse && <YourBreakdown d={d} rated={rated} />}
      {s && <div className="mt-2 grid grid-cols-2 gap-3"><List title="Strengths" items={s.strengths} /><List title="Gaps" items={s.gaps} /></div>}
      {s && d.profileVersion != null && d.scoredAt && <p className="mt-2 text-xs text-muted-foreground">Scored {shortDate(d.scoredAt)} against profile v{d.profileVersion}.</p>}
      {!!s?.dealbreakersHit.length && <p className="mt-2 text-xs text-lo">{rated ? copy.yours.dealbreakerCapped(s.dealbreakersHit.join(', ')) : `Dealbreaker hit: ${s.dealbreakersHit.join(', ')}. Score capped at 2.`}</p>}
    </div>
  );
}

// Source links open only for http(s); anything else is shown as plain text.
const isWeb = (u: string) => /^https?:\/\//i.test(u);
const FACT_LABEL: Record<Fact['key'], string> = {
  size: 'Size', stage: 'Stage', employee_sentiment: 'Employee sentiment', customer_sentiment: 'Customer sentiment',
  interview_process: 'Interview process', benefits: 'Benefits', news: 'News', financial_health: 'Financial health', funding: 'Funding',
  layoffs: 'Layoffs', culture: 'Culture', turnover: 'Turnover',
};
// Only a match or a conflict with the post gets a badge; a fact the post does not mention gets none.
const BADGE: Partial<Record<Fact['vsPost'], readonly [string, string]>> = {
  confirmed: ['matches post', 'bg-hi-soft text-hi'],
  conflicting: ['conflicts with post', 'bg-mid-soft text-mid'],
};
const SURE: Record<NonNullable<Client['sure']>, string> = { high: 'Very likely', medium: 'Likely', low: 'Unsure' };
const sureOf = (c: Client) => (c.how === 'post' ? 'Named in the post' : c.how === 'user' ? 'You set it' : c.sure && SURE[c.sure]);
const KIND: Partial<Record<NonNullable<NonNullable<JobDetail['parse']>['postedBy']>[number]['kind'], string>> = { aggregator: 'aggregator', agency: 'agency', recruiter: 'recruiter' };
const SITES: Record<string, string> = {
  'linkedin.com': 'LinkedIn', 'indeed.com': 'Indeed', 'glassdoor.com': 'Glassdoor', 'dice.com': 'Dice', 'wellfound.com': 'Wellfound',
  'ziprecruiter.com': 'ZipRecruiter', 'theladders.com': 'Ladders',
};
/** The job site's name for the chain: a known site (its host or any subdomain) by brand, else the host without `www.`. */
export function siteName(url: string): string {
  let host: string;
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
  const known = Object.keys(SITES).find((k) => host === k || host.endsWith(`.${k}`));
  return known ? SITES[known] : host;
}
/** A source or evidence link reads as its host without `www.` and opens the URL that leads the entry; any description after it (research
 * stored before the server kept bare URLs) follows as text. An entry not led by an http(s) URL stays plain text. A host may break
 * anywhere; text breaks a word only when it cannot fit a line. So nothing runs past a 360 px panel. */
const WebLink = ({ u }: { u: string }) => {
  const url = leadingUrl(u);
  let host: string | undefined;
  try { host = url && new URL(url).hostname.replace(/^www\./, ''); } catch { /* not a URL: plain text */ }
  if (!url || !host) return <span className="wrap-anywhere">{u}</span>;
  // The text after the URL, less the ">" or ")" that closes a "<" or "(" before it.
  const t = u.trimStart();
  const after = t.slice(t.indexOf(url) + url.length);
  const close = ({ '<': '>', '(': ')' } as Record<string, string | undefined>)[t[0]];
  const rest = close && after.startsWith(close) ? after.slice(1) : after;
  return (
    <span className="min-w-0">
      <a href={url} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline">{host}</a>
      {rest.trim() && <span className="wrap-anywhere">{rest.trimEnd()}</span>}
    </span>
  );
};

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

function FactRow({ f, own }: { f: Fact; own: boolean }) {
  const badge = own && BADGE[f.vsPost];
  return (
    <div className="my-1.5 rounded-md border px-2.5 py-2">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="min-w-28 text-[12.5px] text-muted-foreground">{FACT_LABEL[f.key]}</span>
        {f.value == null ? <span className="flex-1 basis-64 text-muted-foreground italic">Nothing found</span> : <span className="flex-1 basis-64">{f.value}</span>}
        {badge && <span className={cn('rounded-full px-[7px] py-px text-[11.5px]', badge[1])}>{badge[0]}</span>}
      </div>
      {f.value != null && (f.asOf || f.sources.length > 0) && (
        <div className="mt-1 flex flex-wrap gap-x-2.5 text-xs text-muted-foreground">
          {f.asOf && <span>as of {f.asOf}</span>}
          {f.sources.map((u) => <WebLink key={u} u={u} />)}
        </div>
      )}
    </div>
  );
}

// Grouped by topic. New research lists every topic ("Nothing found" when empty); old research only the topics it has.
function Facts({ r }: { r: NonNullable<CompanyView['research']> }) {
  return TOPIC_GROUPS.map((g) => {
    const rows = g.topics.flatMap((key): Fact[] => {
      const f = r.facts.find((x) => x.key === key);
      return f ? [f] : r.old ? [] : [{ key, value: null, sources: [], vsPost: 'not_in_post' }];
    });
    return rows.length > 0 && (
      <div key={g.name}>
        <div data-testid="group" className="mt-3 mb-1 text-xs tracking-wide text-muted-foreground uppercase">{g.name}</div>
        {rows.map((f) => <FactRow key={f.key} f={f} own={r.own} />)}
      </div>
    );
  });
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
        <Input aria-label="Client company name" placeholder="Client company name" maxLength={120} autoFocus value={name} className="w-auto min-w-0 flex-1 basis-48" onChange={(e) => setName(e.target.value)} />
        <Button type="submit" size="sm" disabled={!ready}>Save</Button>
        <Button type="button" size="sm" variant="ghost" onClick={close}>Cancel</Button>
      </div>
      {run.error && <p role="alert" className="text-xs text-lo">{run.error.message}</p>}
    </form>
  );
}

// The research step's own running text (ui-spec States) over skeleton lines: "Researching Turing… this takes about a minute." or "Looking
// for the client Ladders is hiring for…". The Progress block shows the step too (accepted duplication). A waiting run is not on its
// step: it shows its wait instead.
export function Loading({ progress: { label, waiting, phase } }: { progress: NonNullable<JobDetail['progress']> }) {
  return (
    <>
      <p className="break-words text-muted-foreground">{waiting ?? (phase === 'researching' ? `${label}… this takes about a minute.` : `${label}…`)}</p>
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
  if (d.progress?.step === 3 && !r) return <Loading progress={d.progress} />;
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
      {r ? <Facts r={r} /> : <p>No research yet.</p>}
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
        {/* Text the user pasted was read, not the link (often a login page); Open original post still opens the link. */}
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
