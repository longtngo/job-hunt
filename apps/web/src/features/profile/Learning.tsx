import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { copy, LEARN_MIN, LEARN_RUN_SAYS, PREF_TEXT_MAX, SCORE_LABEL, SIGNAL_WEIGHT, type LearnedRule, type LearningData, type RejectedEntry } from '@jh/shared';
import { flushSync } from 'react-dom';
import { toast } from '@/lib/messages';
import { ChevronDown, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { api, ApiError, inputRefused } from '@/api/client';
import { useAddPref, useApi, useJobs, useLearn, useLearning, useLostSave, usePatchPref, usePatchProfile } from '@/api/hooks';
import { useDraft, useSave } from '@/lib/drafts';
import { plural } from '@/lib/format';
import { focusLost } from '@/lib/return-focus';
import { cn } from '@/lib/utils';
import { useUnsaved } from './leave';
import { BOX, CONTROL, SaveBar, SettingRow, toTitle, Toggle, guarded, undoOf } from './SettingRow';

const L = copy.learning;
type Pref = LearningData['prefs'][number];
const Alert = ({ children, id }: { children: React.ReactNode; id?: string }) => <p id={id} role="alert" className="text-sm text-destructive">{children}</p>;
const H3 = ({ id, children }: { id?: string; children: React.ReactNode }) => <h3 id={id} className="mt-4 mb-1 text-sm font-semibold">{children}</h3>;
const callout = 'rounded-md px-3 py-2 text-[13px]';
const muted = `${callout} bg-muted text-muted-foreground`;

/** Share within 1 point by week; an empty week (null) draws no point. */
function Spark({ pts, worse }: { pts: (number | null)[]; worse: boolean }) {
  const w = 240, h = 56;
  const xy = pts.flatMap((p, i) => (p == null ? [] : [{ p, x: Math.round((i * (w - 8)) / (pts.length - 1)) + 4, y: Math.round(h - 6 - p * (h - 12)) }]));
  if (!xy.length) return null;
  const color = worse ? 'var(--mid)' : 'var(--primary)';
  return (
    <div className="flex-[1_1_200px] rounded-lg border px-3 py-2.5">
      <div className="text-xs text-muted-foreground">{L.trendTitle}</div>
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={L.trendLabel(xy[0].p, xy[xy.length - 1].p)} className="max-w-full">
        <line x1="4" x2={w - 4} y1={h - 6} y2={h - 6} stroke="var(--border)" />
        <polyline fill="none" stroke={color} strokeWidth="2" points={xy.map((q) => `${q.x},${q.y}`).join(' ')} />
        {xy.map((q) => <circle key={q.x} cx={q.x} cy={q.y} r="2.5" fill={color} />)}
      </svg>
      <div className="text-xs text-muted-foreground">{L.trend}</div>
    </div>
  );
}

function Signals({ s, lessons }: { s: LearningData['signals']; lessons: number }) {
  const rows: [keyof typeof L.signals, number, number][] = [
    ['own', 1, s.rated], ['moved_back', SIGNAL_WEIGHT.moved_back, s.movedBack], ['applied', SIGNAL_WEIGHT.applied, s.applied], ['pass', SIGNAL_WEIGHT.pass, s.pass], ['ok', SIGNAL_WEIGHT.ok, s.ok],
  ];
  const th = 'border-b px-1.5 py-1 text-left font-medium';
  const td = 'border-b px-1.5 py-1';
  return (
    <>
      <details className="mt-3">
      <summary className="cursor-pointer py-1 text-sm font-semibold max-[840px]:py-3 [@media(height<480px)]:py-3">{L.signalsTitle}</summary>
      <p className="mb-1.5 text-sm">{L.learnedFrom(s.rated, s.applied, s.pass, s.ok, s.movedBack)} {lessons >= LEARN_MIN ? L.weighted(s.weight) : L.notYet}</p>
      <table className="my-2 w-full border-collapse text-[13px]">
        <thead><tr><th className={th}>{L.signalHead.signal}</th><th className={`${th} text-right`}>{L.signalHead.counts}</th><th className={`${th} text-right`}>{L.signalHead.soFar}</th><th className={th}>{L.signalHead.why}</th></tr></thead>
        <tbody>
          {rows.map(([k, weight, n]) => (
            <tr key={k}><td className={td}>{L.signals[k].label}</td><td className={`${td} text-right tabular-nums`}>{weight}</td><td className={`${td} text-right tabular-nums`}>{n}</td><td className={`${td} text-xs text-muted-foreground`}>{L.signals[k].why}</td></tr>
          ))}
        </tbody>
      </table>
      </details>
    </>
  );
}

// Without the field path the API puts on a 400 ("text: ..."), so it reads as a sentence.
const reason = (e: unknown) => (e instanceof Error ? e.message.replace(/^text: /, '') : String(e));
// A refusal (4xx) carries the reason in plain words; anything else gets the plain line alone.
const withReason = (line: string, e: unknown) => (e instanceof ApiError && e.status < 500 ? `${line} ${reason(e)}` : line);
const textProps = { className: cn('min-w-0 flex-[1_1_240px]', CONTROL, BOX), required: true, maxLength: PREF_TEXT_MAX };
const rowBox = 'flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b py-2.5 text-sm';
const iconBox = 'size-9 max-[840px]:size-11 [@media(height<480px)]:size-11';
/** A delete that asks "Confirm?": the row keeps the icon's room, and the word grows leftward over the row, so no line of it moves. */
function Trash({ name, ...rest }: { name: string; describedBy: string; disabled: boolean; onConfirm: () => void }) {
  return (
    <span className={cn('relative', iconBox)}>
      <ConfirmButton label={<Trash2 className="size-4" aria-hidden />} aria-label={name} title={name} variant="ghost"
        className="absolute top-0 right-0 h-full min-w-full px-2" aria-disabled={rest.disabled} aria-describedby={rest.describedBy} onConfirm={rest.onConfirm} />
    </span>
  );
}

/** Focuses `ref` when `open` turns false and focus went nowhere (the field or button that had it is gone). */
function useReturnFocus(open: boolean, ref: React.RefObject<HTMLElement | null>) {
  const was = useRef(false);
  useEffect(() => { if (was.current && !open && focusLost(null)) ref.current?.focus(); was.current = open; }, [open, ref]);
}

function PrefRow({ p }: { p: Pref }) {
  const patch = usePatchPref();
  const track = useLostSave();
  const [draft, setDraft] = useState<string | null>(null);
  const [failed, setFailed] = useState<'save' | 'delete' | null>(null);
  const editBtn = useRef<HTMLButtonElement>(null);
  const errId = useId();
  const textId = useId(); // the preference's own words name what the delete button acts on
  // Closings while a save can be out (Escape, Cancel) are counted: a save settles for the opening it was made from. Closed since, its
  // error has nowhere to show (a toast says it) and its success must not close an editor opened again.
  const opening = useRef(0);
  useReturnFocus(draft !== null, editBtn);
  // Pending presses are ignored rather than disabled: a disabled button drops the focus it holds.
  // The rejections below are handled: the row shows the error from `failed` and the mutation's state.
  // Unchanged (as the API trims it): nothing to send, and sending would make a learned one yours.
  const save = (text: string): Promise<boolean> => {
    if (patch.isPending) return Promise.resolve(false);
    setFailed(null);
    if (text.trim() === p.text) { setDraft(null); return Promise.resolve(true); }
    const at = opening.current; const mine = () => opening.current === at; const s = track(`pref-${p.id}`, L.saveLost(p.text), mine);
    return patch.mutateAsync({ id: p.id, text }).then(() => { if (mine()) setDraft(null); return true; }, () => { if (mine()) setFailed('save'); s.failed(); return false; });
  };
  const del = () => { if (patch.isPending) return; setFailed(null); const s = track(`pref-${p.id}`, L.deleteLost(p.text)); patch.mutateAsync({ id: p.id, state: 'deleted' }).catch(() => { setFailed('delete'); s.failed(); }); };
  const deleting = patch.isPending && patch.variables && 'state' in patch.variables && patch.variables.state === 'deleted';
  const cancel = () => { opening.current++; setDraft(null); setFailed(null); };
  useUnsaved(draft !== null && draft.trim() !== p.text, { name: 'What it learned', busy: patch.isPending, save: () => save(draft ?? p.text), discard: cancel });
  if (draft !== null)
    return (
      <li>
        <form className={rowBox} onSubmit={(e) => { e.preventDefault(); void save(draft); }} onKeyDown={(e) => { if (e.key === 'Escape') cancel(); }}>
          <Input {...textProps} autoFocus readOnly={patch.isPending} aria-label={L.editLabel} aria-invalid={(failed === 'save' && inputRefused(patch.error)) || undefined} aria-describedby={failed === 'save' ? errId : undefined} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <Button type="submit" variant="outline" className={CONTROL} aria-disabled={patch.isPending}>{L.save}</Button>
          <Button type="button" variant="ghost" className={CONTROL} onClick={cancel}>{L.cancel}</Button>
          {failed === 'save' && <div className="basis-full"><Alert id={errId}>{withReason(L.saveError, patch.error)}</Alert></div>}
        </form>
      </li>
    );
  return (
    <li className={rowBox}>
      <span className="min-w-0 flex-[1_1_220px]"><span id={textId}>{p.text}</span><br /><span className="text-[11.5px] text-muted-foreground">{p.origin === 'user' || p.support == null ? L.writtenByYou : L.fromRated(p.support)}</span></span>
      <span className="flex flex-none gap-2">
        {/* Ignored while this row's delete is out (as Delete is while a save is): its error shows only with the editor closed. */}
        <Button ref={editBtn} variant="ghost" size="icon" className={iconBox} aria-label={L.editLabel} title={L.editLabel} aria-disabled={deleting} onClick={() => { if (deleting) return; setDraft(p.text); setFailed(null); }}><Pencil className="size-4" aria-hidden /></Button>
        <Trash name={L.deletePref} disabled={patch.isPending} describedBy={textId} onConfirm={del} />
      </span>
      {failed === 'delete' && <div className="basis-full"><Alert>{L.deleteError}</Alert></div>}
    </li>
  );
}

function AddPref() {
  const add = useAddPref();
  const track = useLostSave();
  const [draft, setDraft] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const errId = useId();
  // Closings are counted, as in PrefRow: an add settles for the opening it was made from.
  const opening = useRef(0);
  useReturnFocus(draft !== null, btn);
  const close = () => { opening.current++; setDraft(null); add.reset(); };
  // The rejection is handled: the form shows the mutation's error and keeps the text, or a toast says it once the form is gone. Adds
  // add up, so each text is its own save: a later add of other text must not silence it.
  // close() resets the mutation, so an add closed while out never shows its error in a form opened later.
  const submit = (text: string): Promise<boolean> => {
    if (add.isPending) return Promise.resolve(false);
    const at = opening.current; const mine = () => opening.current === at;
    const s = track(`learning-add-${text}`, L.addLost(text), mine);
    return add.mutateAsync(text).then(() => { if (mine()) close(); return true; }, () => { s.failed(); return false; });
  };
  useUnsaved(!!draft?.trim(), { name: 'What it learned', busy: add.isPending, save: () => submit(draft ?? ''), discard: close });
  if (draft === null) return <Button ref={btn} variant="outline" className={CONTROL} onClick={() => setDraft('')}>{L.addPref}</Button>;
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void submit(draft); }} onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
      <Input {...textProps} autoFocus readOnly={add.isPending} aria-label={L.addPref} aria-invalid={(add.isError && inputRefused(add.error)) || undefined} aria-describedby={add.isError ? errId : undefined} placeholder={L.addPlaceholder} value={draft} onChange={(e) => setDraft(e.target.value)} />
      <Button type="submit" variant="outline" className={CONTROL} aria-disabled={add.isPending}>{L.add}</Button>
      <Button type="button" variant="ghost" className={CONTROL} onClick={close}>{L.cancel}</Button>
      {add.isError && <div className="basis-full"><Alert id={errId}>{withReason(L.saveError, add.error)}</Alert></div>}
    </form>
  );
}

function UseSwitch({ on }: { on: boolean }) {
  const put = usePatchProfile();
  const track = useLostSave();
  const shown = put.isPending && put.variables.useLearned !== undefined ? put.variables.useLearned : on;
  // Ignored while saving, never disabled, so it keeps focus.
  const flip = () => {
    const was = shown, s = track('use-learned-save', L.switchLost);
    const said = guarded('use-learned', was);
    put.mutateAsync({ useLearned: !was }).then(() => said(L.use, () => put.mutateAsync({ useLearned: was })), s.failed);
  };
  return (
    <SettingRow id="use-learned" label={L.use} hint={shown ? L.useOn : L.useOff} error={put.isError ? L.switchError : undefined} width="w-auto">
      <Toggle id="use-learned" on={shown} label={L.use} disabled={put.isPending} describedBy={put.isError ? 'use-learned-h use-learned-m' : 'use-learned-h'} onFlip={flip} />
    </SettingRow>
  );
}

/** The comments a rule needs before it rejects: typed, so it waits for Save. */
function RuleMin({ value }: { value: number }) {
  const put = usePatchProfile();
  const track = useLostSave();
  const key = 'settings:learned';
  const { value: f, set, clear, dirty } = useDraft(key, { min: String(value) });
  const flow = useSave(key, () => { clear(); toTitle(); });
  const n = Number(f.min);
  const invalid = !(Number.isInteger(n) && n >= 1 && n <= 10 && f.min.trim() !== ''); // '' reads as 0
  const save = () => new Promise<boolean>((done) => {
    if (flow.busy) return done(false);
    if (invalid) { document.getElementById('rule-min')?.focus(); return done(false); }
    const s = track('rule-min-save', L.ruleMinLost);
    flow.save(() => put.mutateAsync({ learnRuleMin: n }), () => { clear(); toast('Saved'); done(true); }, () => { s.failed(); done(false); });
  });
  const discard = () => { flow.drop(); put.reset(); flushSync(clear); toTitle(); };
  useUnsaved(dirty, { name: 'What it learned', busy: flow.busy, save, discard });
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate>
      <SettingRow id="rule-min" label={L.ruleMinLabel} hint={L.ruleMinHelp} error={invalid ? L.ruleMinInvalid : put.isError ? L.ruleMinLost : undefined} width="w-28">
        <Input id="rule-min" type="number" min={1} max={10} readOnly={flow.busy} className={cn('w-full text-right', CONTROL, BOX)} aria-invalid={invalid || undefined} aria-describedby={invalid || put.isError ? 'rule-min-h rule-min-m' : 'rule-min-h'} value={f.min} onChange={(e) => set('min', e.target.value)} />
      </SettingRow>
      {(dirty || flow.busy) && <SaveBar name="What it learned" busy={flow.busy} onSave={() => void save()} onDiscard={discard} />}
    </form>
  );
}

/** The jobs a switched-off rule filtered and that are still in Filtered: one press brings them all back, with one Undo. */
function BringBack({ r }: { r: LearnedRule }) {
  const { data } = useJobs();
  const mine = (data?.rejected ?? []).filter((e) => e.rule?.id === r.id && data!.jobs.some((j) => j.id === e.jobId && !j.archived));
  const move = useApi(async (items: RejectedEntry[]) => {
    const done = await Promise.allSettled(items.map((e) => api('POST', `jobs/${e.jobId}/move-back`, { eventId: e.eventId, housekeeping: true })));
    return items.filter((_, i) => done[i].status === 'fulfilled').map((e) => e.jobId);
  });
  const undo = useApi((ids: number[]) => Promise.all(ids.map((id) => api('POST', `jobs/${id}/move-back/undo`))), [], { silent: true });
  const bring = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (move.isPending) return;
    const button = e.currentTarget;
    move.mutateAsync(mine).then((moved) => {
      // The button goes with the jobs (now, or with the next draw): focus stays on the rule.
      if (document.activeElement === button || focusLost(null)) document.getElementById(`rule-${r.id}`)?.focus();
      if (moved.length < mine.length) toast.error(`Couldn't bring back ${plural(mine.length - moved.length, 'job')}. Try again.`);
      if (!moved.length) return;
      toast(`Moved ${plural(moved.length, 'job')} back to your Inbox`, { id: `bring-${r.id}`, undo: undoOf(`Moved ${plural(moved.length, 'job')} back to Filtered`, "Couldn't undo that move.", () => undo.mutateAsync(moved), `#rule-${r.id}`) });
    }, () => undefined);
  };
  if (!mine.length) return null;
  return (
    <p className="basis-full text-muted-foreground">
      It filtered {plural(mine.length, 'job')} still in Filtered. <Button variant="link" className="h-auto p-0 align-baseline underline max-[840px]:min-h-11" aria-disabled={move.isPending || undefined} onClick={bring}>Bring {mine.length > 1 ? 'them' : 'it'} back</Button>
    </p>
  );
}

/** "From n comments": opens the jobs that back a rule (the list itself sits under the row, see SourceList). */
function Sources({ r, open, controls, onToggle }: { r: LearnedRule; open: boolean; controls: string; onToggle: () => void }) {
  return (
    <button type="button" aria-expanded={open} aria-controls={controls} onClick={onToggle} className="inline-flex items-center gap-0.5 text-muted-foreground underline-offset-2 hover:underline max-[840px]:min-h-11 pointer-coarse:min-h-11 [@media(height<480px)]:min-h-11">
      {L.fromComments(r.support)}<ChevronDown className={`size-3.5 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
    </button>
  );
}

function SourceList({ r, id }: { r: LearnedRule; id: string }) {
  return (
    <ul id={id} className="basis-full list-disc pl-5 text-xs text-muted-foreground">
      {r.sources.flatMap((x) => { const t = x.comment !== null ? L.source(x.title, x.company, x.comment) : x.rating !== null ? L.sourceRated(x.title, x.company, x.rating) : null; return t === null ? [] : [<li key={x.jobId}>{t}</li>]; })}
    </ul>
  );
}

/** What a rule says about itself: its chip and, when there is something to explain, a warning (red when paused, else amber). */
function ruleNotes(r: LearnedRule, min: number): { chip: string; warn: string | null } {
  const why = r.blockWhy ?? '';
  const w = r.conflictWith ?? 'note';
  switch (r.state) {
    case 'rejecting':
      return { chip: L.chip.rejecting, warn: r.block === 'conflict' ? L.warn.onDespiteConflict(w) : r.block === 'newer' ? L.warn.onDespiteNewer : null };
    case 'waiting': return { chip: L.chip.waiting(r.support, min), warn: null };
    case 'paused': return { chip: L.chip.paused(r.moveBacks), warn: L.warn.paused(r.moveBacks) };
    case 'off':
      return r.block === 'conflict' ? { chip: L.chip.ignored(w), warn: why.startsWith(LEARN_RUN_SAYS) ? L.warn.ignoredUnverified(why) : L.warn.ignored(w, why) }
        : r.block === 'newer' ? { chip: L.chip.newer, warn: L.warn.newer(why) }
        : { chip: L.chip.offByYou, warn: null };
  }
}

function RuleRow({ r, min }: { r: LearnedRule; min: number }) {
  const patch = usePatchPref();
  const track = useLostSave();
  const [failed, setFailed] = useState<'switch' | 'delete' | null>(null);
  const errId = useId();
  const textId = useId(); // the rule's own words name what the switch and the delete button act on
  const listId = useId();
  const [open, setOpen] = useState(false);
  const { chip, warn } = ruleNotes(r, min);
  const locked = r.state === 'waiting' || r.state === 'paused';
  const title = r.state === 'waiting' ? L.ruleTitle.waiting(r.support, min) : r.state === 'paused' ? L.ruleTitle.paused : r.on ? L.ruleTitle.on : L.ruleTitle.off;
  // Pending presses are ignored rather than disabled, so the control keeps focus; the rejections are handled by the row or a toast.
  const flip = () => {
    setFailed(null);
    const was = r.on, s = track(`pref-${r.id}`, L.ruleSwitchLost(r.text));
    const said = guarded(`rule-switch-${r.id}`, was);
    patch.mutateAsync({ id: r.id, on: !was }).then(() => said(`rule switched ${was ? 'off' : 'on'}`, () => patch.mutateAsync({ id: r.id, on: was })), () => { setFailed('switch'); s.failed(); });
  };
  const del = () => { if (patch.isPending) return; setFailed(null); const s = track(`pref-${r.id}`, L.deleteLost(r.text)); patch.mutateAsync({ id: r.id, state: 'deleted' }).catch(() => { setFailed('delete'); s.failed(); }); };
  return (
    <li id={`rule-${r.id}`} data-mark tabIndex={-1} className={`${rowBox} items-start outline-none focus:ring-2 focus:ring-ring`}>
      <div className="flex w-full items-start gap-2.5">
        <div className="min-w-0 flex-1 wrap-anywhere">
          <span id={textId}>{r.text}</span>
          <span className="block"><Sources r={r} open={open} controls={listId} onToggle={() => setOpen(!open)} /></span>
          <span className={cn('block', r.state === 'rejecting' ? 'text-hi' : r.state === 'paused' ? 'text-mid' : 'text-muted-foreground')}>{chip}</span>
        </div>
        <span className="flex flex-none items-center gap-2">
          <Toggle id={`rule-switch-${r.id}`} on={r.on} label={L.ruleSwitch} title={title} disabled={locked || patch.isPending} describedBy={failed === 'switch' ? `${textId} ${errId}` : textId} onFlip={flip} />
          <Trash name={L.deleteRule} disabled={patch.isPending} describedBy={failed === 'delete' ? `${textId} ${errId}` : textId} onConfirm={del} />
        </span>
      </div>
      {open && <SourceList r={r} id={listId} />}
      {warn && <p className={`basis-full text-xs ${r.state === 'paused' ? 'text-lo' : 'text-mid'}`}>{warn}</p>}
      {!r.on && <BringBack r={r} />}
      {failed && <div className="basis-full"><Alert id={errId}>{failed === 'switch' ? L.ruleSwitchLost(r.text) : L.deleteLost(r.text)}</Alert></div>}
    </li>
  );
}

function Learned({ d }: { d: LearningData }) {
  const learn = useLearn();
  const track = useLostSave();
  const list = useRef<HTMLUListElement>(null);
  const { agreement: a, run } = d;
  const busy = learn.isPending || run?.state === 'running';
  // Learn presses are ignored while busy, never disabled, so the button keeps focus.
  const runningLine = useRef<HTMLDivElement>(null);
  // A run started swaps Learn now / Try again for the running line, which takes the focus they had. A quick run already done leaves the
  // button in place (Try again's becomes Learn now), so it keeps focus; what it learned takes it only if focus was lost anyway.
  // A refusal keeps the button, and the alert shows it.
  // The hand-off runs on the refetched data's render (the one that removes the button), which comes before the mutation settles.
  const handoff = useRef(false);
  // The run this page started: `at` of the run listed when it was pressed, so that older run is never the one that just finished. Kept
  // in state, so the line stays until the page is left.
  const [pressedOver, setPressedOver] = useState<{ at: string | null } | null>(null);
  const run1 = (fresh?: true) => {
    if (busy) return;
    const before = run?.at ?? null;
    setPressedOver(null); // a new press (even one refused) is not the run that just finished
    // Armed before the call: the mutation settles only after its refetches, so the render that removes the button comes first.
    handoff.current = true;
    const s = track('learn-run', L.learnLost);
    learn.mutateAsync(fresh ? { fresh } : {}).then(() => setPressedOver({ at: before }), () => { handoff.current = false; s.failed(); });
  };
  const justLearned = !!pressedOver && run?.state === 'done' && run.at !== pressedOver.at;
  // Used up only by the render that can remove the button: a run listed as running, or the call settled. A data change while the call is
  // out (a focus refetch, an added preference) leaves the button in place and the hand-off armed.
  useEffect(() => {
    if (handoff.current && (run?.state === 'running' || !learn.isPending)) { handoff.current = false; if (focusLost(null)) (run?.state === 'running' ? runningLine.current : list.current)?.focus(); }
  }, [d, run, learn.isPending]);
  // One status region, mounted in every run state, so a screen reader hears its text change: running, then just learned.
  const status = run?.state === 'running' ? L.learning : justLearned ? L.justLearned : null;
  return (
    <>
      <div role="status">{a.dropped && (
        <div className={`${callout} mt-3 bg-mid-soft text-mid`}>
          <b>{L.droppedTitle}</b> {L.dropped(a.dropped.within, a.dropped.of, a.dropped.wasWithin, a.dropped.wasOf)}
          <span className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => list.current?.focus()}>{L.review}</Button>
            <Button size="sm" variant="outline" aria-disabled={busy} onClick={() => run1(true)}>{L.learnAgain(d.rated)}</Button>
          </span>
        </div>
      )}</div>
      <h3 className="mt-3 text-base font-semibold">How well it matches you</h3>
      <div className="mt-3 flex flex-wrap gap-2.5">
        <div className="min-w-0 flex-[1_1_200px] rounded-lg border px-3 py-2.5">
          <div className="text-xs text-muted-foreground">{L.jobsRated}</div><div className="text-[22px] font-bold">{d.lessons}</div>
          <div className="text-xs text-muted-foreground">{L.sinceLearning(Math.max(0, d.lessons - LEARN_MIN))}</div>
        </div>
        {a.counted > 0 && (
          <div className="min-w-0 flex-[1_1_200px] rounded-lg border px-3 py-2.5">
            <div className="text-xs text-muted-foreground">{L.agreementLabel}</div><div className="text-[22px] font-bold">{L.agreementValue(a.last.within, a.last.of)}</div>
            <div className="text-xs">{L.agreement(a.last.within, a.last.of, a.all.within, a.all.of)}</div>
          </div>
        )}
        <Spark pts={a.trend} worse={!!a.dropped} />
      </div>
      <Signals s={d.signals} lessons={d.lessons} />
      {([[L.differHigher, 1], [L.differLower, -1]] as const).map(([heading, side]) => {
        // Half a point or less apart is about the same: not listed.
        const rows = d.differ.filter((x) => x.delta * side >= 0.5).sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));
        return rows.length > 0 && (
          <Fragment key={heading}>
            <H3>{heading}</H3>
            <dl className="my-1.5 grid gap-1 text-sm">
              {rows.map(({ criterion, delta }) => <div key={criterion} className="flex justify-between gap-3 border-b py-1"><dt>{SCORE_LABEL[criterion]}</dt><dd className="tabular-nums">{L.differBy(delta)}</dd></div>)}
            </dl>
          </Fragment>
        );
      })}
      <h3 id="rules-title" className="mt-5 text-base font-semibold">Rules that filter jobs out</h3>
      {d.dealbreakers.length === 0 && <p className={`${muted} mt-1.5`}>{d.comments === 0 ? L.nothingYet : L.noRulesYet}</p>}
      <ul aria-labelledby="rules-title">
        {d.dealbreakers.map((r) => <RuleRow key={r.id} r={r} min={d.ruleMin} />)}
      </ul>
      <RuleMin value={d.ruleMin} />
      <h3 id="learned-title" className="mt-5 text-base font-semibold">What it thinks you like</h3>
      <UseSwitch on={d.use} />
      <ul ref={list} tabIndex={-1} aria-labelledby="learned-title" className="mb-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {d.prefs.map((p) => <PrefRow key={p.id} p={p} />)}
      </ul>
      <AddPref />
      <div ref={runningLine} data-run-line tabIndex={-1} role="status" className={status ? `${muted} mt-3 outline-none` : 'outline-none'}>{status}</div>
      {run?.state === 'running' ? null
        : run?.state === 'failed' ? <div className={`${callout} mt-3 flex flex-wrap items-center gap-2.5 bg-lo-soft text-lo`}>{L.failed(run.error ?? '')}<Button key="learn" data-learn size="sm" variant="outline" className="max-[840px]:min-h-11 [@media(height<480px)]:min-h-11" aria-disabled={busy} onClick={() => run1()}>{L.tryAgain}</Button></div>
        // Learning is on demand (design section 2): Learn now whenever no run runs; the ready line only before the first run.
        // One key for Try again and Learn now: a run done before the page looks again turns one into the other in place, keeping focus.
        : <div className={`${muted} mt-3 flex flex-wrap items-center gap-2.5`}>{run === null && L.ready}<Button key="learn" size="sm" variant="outline" className="max-[840px]:min-h-11 [@media(height<480px)]:min-h-11" aria-disabled={busy} onClick={() => run1()}>{L.learnNow}</Button></div>}
      {learn.isError && <div className="mt-2"><Alert>{learn.error instanceof ApiError && learn.error.status === 409 ? reason(learn.error) : L.learnError}</Alert></div>}
    </>
  );
}

/** The "What it learned" page under its title. `onInbox`: the start, before there is enough to learn from, sends you to rate some. */
export function Learning({ onInbox }: { onInbox?: () => void }) {
  const { data: d } = useLearning();
  const root = useRef<HTMLDivElement>(null);
  const last = useRef<Element | null>(null); // what had focus in the section
  // New data can take away the control that had focus (Try again once the load works, Learn now once a run reads running, however
  // late) or empty the running line it sat on. The parts' own hand-offs run first; this catches what they leave: the running line
  // while a run runs; from the emptied line, Try again after a failed run, else the preferences; anything else, the section heading.
  // Focus the user moved out of the section themselves (a click on blank space) is theirs: `last` is cleared, so nothing is taken back.
  useEffect(() => {
    const was = last.current, el = root.current;
    if (!was || !el) return;
    const line = el.querySelector<HTMLElement>('[data-run-line]');
    const emptied = document.activeElement === was && was === line && !line.textContent;
    if (!emptied && !(focusLost(null) && !was.isConnected)) return;
    const target = d?.run?.state === 'running' ? line
      : emptied ? el.querySelector<HTMLElement>(d?.run?.state === 'failed' ? '[data-learn]' : 'ul[aria-labelledby="learned-title"]')
      : null;
    (target ?? el.closest('section, [data-mark]')?.querySelector<HTMLElement>('h2'))?.focus({ preventScroll: true });
  }, [d]);
  // A blur whose control is still on the page a moment later was the user's move; one removed by a render is not. A move inside the
  // section has already set `last` to the new control.
  const left = (e: React.FocusEvent) => {
    const t = e.target;
    setTimeout(() => { if (t.isConnected && last.current === t) last.current = null; });
  };
  return <div ref={root} onFocus={(e) => { last.current = e.target; }} onBlur={left}><Content onInbox={onInbox} /></div>;
}

/** An API older than this bundle answers without the rule fields: read them as none, and the lessons as the rated jobs. */
const compatible = (d: LearningData | undefined): LearningData | undefined =>
  d && { ...d, dealbreakers: d.dealbreakers ?? [], lessons: d.lessons ?? d.rated, comments: d.comments ?? 0, ruleMin: d.ruleMin ?? 2 };

function Content({ onInbox }: { onInbox?: () => void }) {
  const { data: raw, isError, refetch, isFetching, errorUpdatedAt } = useLearning();
  // A reload with no data puts the query back to pending: the error stays shown (with Try again, so it keeps focus) until it answers.
  const d = compatible(raw);
  if (!d && (isError || errorUpdatedAt > 0))
    return <div className="flex flex-wrap items-center gap-2.5 text-sm"><span role="alert">{L.loadError}</span><Button size="sm" variant="outline" aria-disabled={isFetching} onClick={() => { if (!isFetching) void refetch(); }}>{L.tryAgain}</Button></div>;
  if (!d) return <Skeleton className="h-24 w-full" />;
  if (d.lessons >= LEARN_MIN) return <Learned d={d} />;
  return (
    <>
      <div className={muted}>
        <b>{d.lessons === 0 ? L.zeroTitle : L.few(d.lessons)}</b> <span>{d.lessons === 0 ? L.zeroBody : L.fewMore(d.lessons)}</span>
      </div>
      <div className="mt-3 h-2 max-w-[260px] overflow-hidden rounded bg-muted"><i className="block h-full bg-primary" style={{ width: `${(d.lessons / LEARN_MIN) * 100}%` }} /></div>
      <p className="text-xs text-muted-foreground">{[L.ratingsOf5(d.lessons), d.ratedNames.join(', ')].filter(Boolean).join(' · ')}</p>
      {onInbox && <Button className={cn('mt-3', CONTROL)} onClick={onInbox}>Go to Inbox</Button>}
      <h3 className="mt-5 text-base font-semibold">Rules that filter jobs out</h3>
      <p className="text-sm text-muted-foreground">None yet. Pass on a job with a short reason ("low salary", "no ruby experience"): repeated reasons become rules.</p>
      <Signals s={d.signals} lessons={d.lessons} />
    </>
  );
}
