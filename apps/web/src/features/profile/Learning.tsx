import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { copy, LEARN_MIN, PREF_TEXT_MAX, SCORE_LABEL, SIGNAL_WEIGHT, type LearningData } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/api/client';
import { useAddPref, useLearn, useLearning, usePatchPref, usePutProfile } from '@/api/hooks';
import { focusLost } from '@/lib/return-focus';
import { useMounted } from '@/lib/use-mounted';

const L = copy.learning;
type Pref = LearningData['prefs'][number];
const Alert = ({ children }: { children: React.ReactNode }) => <p role="alert" className="text-sm text-destructive">{children}</p>;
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
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={L.trendLabel(xy[0].p, xy[xy.length - 1].p)} className="max-w-full">
        <line x1="4" x2={w - 4} y1={h - 6} y2={h - 6} stroke="var(--border)" />
        <polyline fill="none" stroke={color} strokeWidth="2" points={xy.map((q) => `${q.x},${q.y}`).join(' ')} />
        {xy.map((q) => <circle key={q.x} cx={q.x} cy={q.y} r="2.5" fill={color} />)}
      </svg>
      <div className="text-xs text-muted-foreground">{L.trend}</div>
    </div>
  );
}

function Signals({ s }: { s: LearningData['signals'] }) {
  const rows: [keyof typeof L.signals, number, number][] = [
    ['own', 1, s.rated], ['moved_back', SIGNAL_WEIGHT.moved_back, s.movedBack], ['applied', SIGNAL_WEIGHT.applied, s.applied], ['pass', SIGNAL_WEIGHT.pass, s.pass], ['ok', SIGNAL_WEIGHT.ok, s.ok],
  ];
  const th = 'border-b px-1.5 py-1 text-left font-medium';
  const td = 'border-b px-1.5 py-1';
  return (
    <>
      <H3>{L.signalsTitle}</H3>
      <p className="mb-1.5 text-sm">{L.learnedFrom(s.rated, s.applied, s.pass, s.ok, s.movedBack)} {s.rated >= LEARN_MIN ? L.weighted(s.weight) : L.notYet}</p>
      <table className="my-2 w-full border-collapse text-[13px]">
        <thead><tr><th className={th}>{L.signalHead.signal}</th><th className={`${th} text-right`}>{L.signalHead.counts}</th><th className={`${th} text-right`}>{L.signalHead.soFar}</th><th className={th}>{L.signalHead.why}</th></tr></thead>
        <tbody>
          {rows.map(([k, weight, n]) => (
            <tr key={k}><td className={td}>{L.signals[k].label}</td><td className={`${td} text-right tabular-nums`}>{weight}</td><td className={`${td} text-right tabular-nums`}>{n}</td><td className={`${td} text-xs text-muted-foreground`}>{L.signals[k].why}</td></tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

// Without the field path the API puts on a 400 ("text: ..."), so it reads as a sentence.
const reason = (e: unknown) => (e instanceof Error ? e.message.replace(/^text: /, '') : String(e));
// A refusal (4xx) carries the reason in plain words; anything else gets the plain line alone.
const withReason = (line: string, e: unknown) => (e instanceof ApiError && e.status < 500 ? `${line} ${reason(e)}` : line);
const textProps = { className: 'h-8 min-w-0 flex-[1_1_240px] text-[13px]', required: true, maxLength: PREF_TEXT_MAX };
const rowBox = 'flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-lg border px-2.5 py-2 text-[13px]';

/** Focuses `ref` when `open` turns false and focus went nowhere (the field or button that had it is gone). */
function useReturnFocus(open: boolean, ref: React.RefObject<HTMLElement | null>) {
  const was = useRef(false);
  useEffect(() => { if (was.current && !open && focusLost(null)) ref.current?.focus(); was.current = open; }, [open, ref]);
}

function PrefRow({ p, onGone, restoring }: { p: Pref; onGone: (p: Pref, gone: boolean) => void; restoring: React.RefObject<number | null> }) {
  const patch = usePatchPref();
  const [draft, setDraft] = useState<string | null>(null);
  const [failed, setFailed] = useState<'save' | 'delete' | null>(null);
  const editBtn = useRef<HTMLButtonElement>(null);
  const delBtn = useRef<HTMLButtonElement>(null);
  useReturnFocus(draft !== null, editBtn);
  // Undo brings the row back as a new one: its Delete takes the focus the Undo button had.
  useEffect(() => { if (restoring.current === p.id) { restoring.current = null; if (focusLost(null)) delBtn.current?.focus(); } }, [p.id, restoring]);
  // Pending presses are ignored rather than disabled: a disabled button drops the focus it holds.
  // The rejections below are handled: the row shows the error from `failed` and the mutation's state.
  // Unchanged (as the API trims it): nothing to send, and sending would make a learned one yours.
  const save = (text: string) => { if (patch.isPending) return; setFailed(null); if (text.trim() === p.text) return setDraft(null); patch.mutateAsync({ id: p.id, text }).then(() => setDraft(null), () => setFailed('save')); };
  const del = () => { if (patch.isPending) return; setFailed(null); onGone(p, true); patch.mutateAsync({ id: p.id, state: 'deleted' }).catch(() => { onGone(p, false); setFailed('delete'); }); };
  const cancel = () => { setDraft(null); setFailed(null); };
  if (draft !== null)
    return (
      <li>
        <form className={rowBox} onSubmit={(e) => { e.preventDefault(); save(draft); }} onKeyDown={(e) => { if (e.key === 'Escape') cancel(); }}>
          <Input {...textProps} autoFocus aria-label={L.editLabel} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <Button type="submit" size="sm" className="aria-disabled:opacity-50" aria-disabled={patch.isPending}>{L.save}</Button>
          <Button type="button" size="sm" variant="outline" onClick={cancel}>{L.cancel}</Button>
          {failed === 'save' && <div className="basis-full"><Alert>{withReason(L.saveError, patch.error)}</Alert></div>}
        </form>
      </li>
    );
  return (
    <li className={rowBox}>
      <span className="min-w-0 flex-[1_1_220px]">{p.text}<br /><span className="text-[11.5px] text-muted-foreground">{p.origin === 'user' || p.support == null ? L.writtenByYou : L.fromRated(p.support)}</span></span>
      <span className="flex gap-2">
        <Button ref={editBtn} size="sm" variant="outline" onClick={() => { setDraft(p.text); setFailed(null); }}>{L.edit}</Button>
        <Button ref={delBtn} size="sm" variant="ghost" className="text-destructive aria-disabled:opacity-50" aria-disabled={patch.isPending} onClick={del}>{L.del}</Button>
      </span>
      {failed === 'delete' && <div className="basis-full"><Alert>{L.deleteError}</Alert></div>}
    </li>
  );
}

function GoneRow({ p, onUndo, onRestored }: { p: Pref; onUndo: () => void; onRestored: () => void }) {
  const patch = usePatchPref();
  const undoBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (focusLost(null)) undoBtn.current?.focus(); }, []); // the Delete that had focus is gone with its row
  // The rejection is handled: the row shows the mutation's error.
  const undo = () => { if (patch.isPending) return; onUndo(); patch.mutateAsync({ id: p.id, state: 'active' }).then(onRestored, () => undefined); };
  return (
    <li className={rowBox}>
      <span className="min-w-0 flex-[1_1_220px]"><s className="text-muted-foreground">{p.text}</s><br /><span className="text-[11.5px] text-muted-foreground">{L.deleted}</span></span>
      <Button ref={undoBtn} size="sm" variant="outline" className="aria-disabled:opacity-50" aria-disabled={patch.isPending} onClick={undo}>{L.undo}</Button>
      {patch.isError && <div className="basis-full"><Alert>{withReason(L.undoError, patch.error)}</Alert></div>}
    </li>
  );
}

function AddPref() {
  const add = useAddPref();
  const [draft, setDraft] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useReturnFocus(draft !== null, btn);
  const close = () => { setDraft(null); add.reset(); };
  // The rejection is handled: the form shows the mutation's error and keeps the text.
  const submit = (text: string) => { if (!add.isPending) add.mutateAsync(text).then(close, () => undefined); };
  if (draft === null) return <Button ref={btn} size="sm" variant="outline" onClick={() => setDraft('')}>{L.addPref}</Button>;
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); submit(draft); }} onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
      <Input {...textProps} autoFocus aria-label={L.addPref} placeholder={L.addPlaceholder} value={draft} onChange={(e) => setDraft(e.target.value)} />
      <Button type="submit" size="sm" className="aria-disabled:opacity-50" aria-disabled={add.isPending}>{L.add}</Button>
      {add.isError && <div className="basis-full"><Alert>{withReason(L.saveError, add.error)}</Alert></div>}
    </form>
  );
}

function UseSwitch({ on }: { on: boolean }) {
  const put = usePutProfile();
  const mounted = useMounted();
  const shown = put.isPending && put.variables.useLearned !== undefined ? put.variables.useLearned : on;
  // Ignored while saving, never disabled, so it keeps focus.
  const flip = () => { if (!put.isPending) put.mutateAsync({ useLearned: !shown }).catch(() => { if (!mounted.current) toast.error(L.switchLost, { id: 'use-learned-save' }); }); };
  return (
    <>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <h3 id="learned-title" className="text-sm font-semibold">{L.learnedTitle}</h3>
        <label className="flex items-center gap-2 text-sm">
          <button type="button" role="switch" aria-checked={shown} aria-label={L.use} aria-disabled={put.isPending} onClick={flip}
            className="relative h-[22px] w-10 flex-none rounded-full bg-input transition-colors after:absolute after:left-[3px] after:top-[3px] after:size-4 after:rounded-full after:bg-white after:transition-[left] aria-checked:bg-primary aria-checked:after:left-[21px] aria-disabled:opacity-50" />
          {L.use}
        </label>
      </div>
      <p className="mt-0.5 mb-1.5 text-xs text-muted-foreground">{shown ? L.useOn : L.useOff}</p>
      {put.isError && <Alert>{L.switchError}</Alert>}
    </>
  );
}

function Learned({ d }: { d: LearningData }) {
  const learn = useLearn();
  const list = useRef<HTMLUListElement>(null);
  // Deleted rows stay struck, with Undo, until you leave: GET /learning lists only active ones. Each is remembered from the press, and
  // shown as deleted only once the server no longer lists it, so a failed delete never shows one.
  // ponytail: a deleted row moves to the end of the list; keeping its place would need the old order kept too.
  const [gone, setGone] = useState<Pref[]>([]);
  const onGone = (p: Pref, is: boolean) => setGone((g) => [...g.filter((x) => x.id !== p.id), ...(is ? [p] : [])]);
  const { agreement: a, run } = d;
  const restoring = useRef<number | null>(null); // the row an Undo is bringing back, whose Delete takes focus
  const listed = new Set(d.prefs.map((p) => p.id));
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
    learn.mutateAsync(fresh ? { fresh } : {}).then(() => setPressedOver({ at: before }), () => { handoff.current = false; });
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
      {a.dropped && (
        <div role="status" className={`${callout} mt-3 bg-mid-soft text-mid`}>
          <b>{L.droppedTitle}</b> {L.dropped(a.dropped.within, a.dropped.of, a.dropped.wasWithin, a.dropped.wasOf)}
          <span className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => list.current?.focus()}>{L.review}</Button>
            <Button size="sm" variant="outline" className="aria-disabled:opacity-50" aria-disabled={busy} onClick={() => run1(true)}>{L.learnAgain(d.rated)}</Button>
          </span>
        </div>
      )}
      <div ref={runningLine} tabIndex={-1} role="status" className={status ? `${muted} mt-3 outline-none` : 'outline-none'}>{status}</div>
      {run?.state === 'running' ? null
        : run?.state === 'failed' ? <div className={`${callout} mt-3 flex flex-wrap items-center gap-2.5 bg-lo-soft text-lo`}>{L.failed(run.error ?? '')}<Button key="learn" size="sm" variant="outline" className="aria-disabled:opacity-50" aria-disabled={busy} onClick={() => run1()}>{L.tryAgain}</Button></div>
        // Learning is on demand (design section 2): Learn now whenever no run runs; the ready line only before the first run.
        // One key for Try again and Learn now: a run done before the page looks again turns one into the other in place, keeping focus.
        : <div className={`${muted} mt-3 flex flex-wrap items-center gap-2.5`}>{run === null && L.ready}<Button key="learn" size="sm" variant="outline" className="aria-disabled:opacity-50" aria-disabled={busy} onClick={() => run1()}>{L.learnNow}</Button></div>}
      {learn.isError && <div className="mt-2"><Alert>{learn.error instanceof ApiError && learn.error.status === 409 ? reason(learn.error) : L.learnError}</Alert></div>}
      <div className="mt-3 flex flex-wrap gap-2.5">
        <div className="min-w-0 flex-[1_1_200px] rounded-lg border px-3 py-2.5">
          <div className="text-xs text-muted-foreground">{L.jobsRated}</div><div className="text-[22px] font-bold">{d.rated}</div>
          <div className="text-xs text-muted-foreground">{L.sinceLearning(d.rated - LEARN_MIN)}</div>
        </div>
        {a.counted > 0 && (
          <div className="min-w-0 flex-[1_1_200px] rounded-lg border px-3 py-2.5">
            <div className="text-xs text-muted-foreground">{L.agreementLabel}</div><div className="text-[22px] font-bold">{L.agreementValue(a.last.within, a.last.of)}</div>
            <div className="text-xs">{L.agreement(a.last.within, a.last.of, a.all.within, a.all.of)}</div>
          </div>
        )}
        <Spark pts={a.trend} worse={!!a.dropped} />
      </div>
      <Signals s={d.signals} />
      {d.differ.length > 0 && (
        <>
          <H3>{L.differTitle}</H3>
          <ul className="my-1.5 grid gap-1.5">
            {[...d.differ].sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta)).map(({ criterion, delta }) => {
              const w = `${Math.min(50, Math.abs(delta) * 16)}%`;
              return (
                <li key={criterion} className="grid grid-cols-[62px_80px_minmax(0,1fr)] items-center gap-2.5 text-[13px] sm:grid-cols-[70px_120px_minmax(0,1fr)]">
                  <span className="text-muted-foreground">{SCORE_LABEL[criterion]}</span>
                  <div aria-hidden="true" className="relative h-2.5 rounded-sm bg-muted after:absolute after:-top-0.5 after:-bottom-0.5 after:left-1/2 after:w-px after:bg-muted-foreground">
                    <i className={`absolute inset-y-0 rounded-sm ${delta < 0 ? 'bg-lo' : 'bg-hi'}`} style={delta < 0 ? { right: '50%', width: w } : { left: '50%', width: w }} />
                  </div>
                  <span>{L.differ(criterion, delta)}</span>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <UseSwitch on={d.use} />
      <ul ref={list} tabIndex={-1} aria-labelledby="learned-title" className="my-1.5 grid gap-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {d.prefs.map((p) => <PrefRow key={p.id} p={p} onGone={onGone} restoring={restoring} />)}
        {gone.filter((p) => !listed.has(p.id)).map((p) => <GoneRow key={p.id} p={p} onUndo={() => { restoring.current = p.id; }} onRestored={() => onGone(p, false)} />)}
      </ul>
      <AddPref />
    </>
  );
}

/** The Profile's "How the scorer learns from you" body; ProfilePage gives it its box. */
export function Learning() {
  const { data: d, isError, refetch, isFetching } = useLearning();
  if (isError && !d)
    return <div className="flex flex-wrap items-center gap-2.5 text-sm"><span role="alert">{L.loadError}</span><Button size="sm" variant="outline" className="aria-disabled:opacity-50" aria-disabled={isFetching} onClick={() => { if (!isFetching) void refetch(); }}>{L.tryAgain}</Button></div>;
  if (!d) return <Skeleton className="h-24 w-full" />;
  if (d.rated >= LEARN_MIN) return <Learned d={d} />;
  return (
    <>
      <div className={muted}>
        <b>{d.rated === 0 ? L.zeroTitle : L.few(d.rated)}</b> <span>{d.rated === 0 ? L.zeroBody : L.fewMore(d.rated)}</span>
      </div>
      <div className="mt-3 h-2 max-w-[260px] overflow-hidden rounded bg-muted"><i className="block h-full bg-primary" style={{ width: `${(d.rated / LEARN_MIN) * 100}%` }} /></div>
      <p className="text-xs text-muted-foreground">{[L.ratingsOf5(d.rated), d.ratedNames.join(', ')].filter(Boolean).join(' · ')}</p>
      <Signals s={d.signals} />
    </>
  );
}
