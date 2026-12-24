import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AutoDismiss, belowLine, DupAuto, DUP_AUTO_DEFAULT, type DupAnswer, BREAKDOWN_KEYS, protectedApplying, copy, DEFAULT_WEIGHTS, DEFAULT_WORK_MODE, HOME_CITY_NAMES, SCORE_LABEL, scoreWeights, type BreakdownKey, type Preferences, type ProfileData } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { ApiError } from '@/api/client';
import { useApplyEnabled, useAutoDismissNow, useJobs, useLostSave, usePatchProfile, useProfile, useRescoreStale, useStaleOkAll, useUploadResume } from '@/api/hooks';
import { readAfterMove, saveAfterMove, type AfterMove } from '@/features/detail/afterMove';
import { plural, shortDate } from '@/lib/format';
import { toast } from '@/lib/messages';
import { cn } from '@/lib/utils';
import { ApplicationDetails } from './ApplicationDetails';
import { Learning } from './Learning';
import { SavedAnswers } from './SavedAnswers';

const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const Box = ({ id, title, hint, children }: { id?: string; title: string; hint?: string; children: React.ReactNode }) => (
  <section id={id} className="mb-4 scroll-mt-4 rounded-xl border bg-card p-4">
    {/* A section someone is sent to (See what the scorer learned) takes focus on its heading. */}
    <h2 tabIndex={id ? -1 : undefined} className="text-base font-semibold outline-none">{title}</h2>
    {hint && <p className="mb-3 text-sm text-muted-foreground">{hint}</p>}
    {children}
  </section>
);
const Field = ({ label, children }: { label: string; children: (id: string) => React.ReactNode }) => (
  <div className="grid gap-1.5"><Label htmlFor={`f-${label}`}>{label}</Label>{children(`f-${label}`)}</div>
);

function Resume({ p }: { p: ProfileData }) {
  const up = useUploadResume();
  const track = useLostSave();
  const file = useRef<HTMLInputElement>(null);
  return (
    <Box title="Resume" hint="PDF or Word (.docx). The text is used for fit scoring.">
      <div className="flex flex-wrap items-center gap-3">
        <span className="rounded-full bg-muted px-2.5 py-0.5 text-sm">{p.resumeFile ?? 'No resume yet'}</span>
        <Button variant="outline" disabled={up.isPending} onClick={() => file.current?.click()}>{up.isPending ? 'Uploading…' : p.resumeFile ? 'Replace' : 'Upload resume'}</Button>
        <input ref={file} type="file" className="sr-only" tabIndex={-1} aria-label="Resume file" accept=".pdf,.docx" onChange={(e) => { const f = e.target.files?.[0]; if (f) up.mutateAsync(f).catch(track('resume-upload', "Couldn't upload your resume. Nothing was changed.").failed); e.target.value = ''; }} />
        {up.isError && <span className="text-sm text-destructive">{errText(up.error)}</span>}
      </div>
    </Box>
  );
}

const WORK_MODES: [Preferences['workMode'], string][] = [['remote-or-hybrid', 'Remote or hybrid'], ['remote-only', 'Remote only'], ['any', 'Any']];

// Its own save, apart from Save preferences: a city picked here never sends the form's other fields. The select is never
// disabled (a disabled select drops keyboard focus), so the choice is a draft that saves once, after the last change.
function HomeCity({ saved, done, setDone }: { saved: string | null; done: boolean; setDone: (v: boolean) => void }) {
  const put = usePatchProfile();
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const track = useLostSave(); // a save queued before leaving still runs; if it fails then, the inline error is gone, so the toast tells
  // The draft, else the profile's, so a failed save reverts by itself. A draft is cleared only by its own save settling,
  // so a newer choice queued behind it keeps showing.
  const shown = draft ?? saved ?? '';
  const change = (v: string) => {
    setDone(false); setDraft(v); const s = track('home-city-save', "Couldn't save your Home city. Your choice was undone."); clearTimeout(timer.current);
    // mutateAsync, not mutate's callbacks: those fire only for the newest call, and an older queued save settles on its own.
    timer.current = setTimeout(() => put.mutateAsync({ homeCity: v || null }).then(() => s.newest() && setDone(true), s.failed)
      .finally(() => s.newest() && setDraft(undefined)), LINE_DEBOUNCE_MS);
  };
  const failed = put.isError && draft === undefined;
  return (
    <Field label="Home city">{(id) => (
      <>
        <select id={id} value={shown} className="h-9 rounded-md border bg-transparent px-2 text-sm" onChange={(e) => change(e.target.value)}>
          <option value="">Not set</option>
          {HOME_CITY_NAMES.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        {/* One line: Saved or the error takes the hint's place, so neither moves what is below. The status is mounted before its text,
            so a screen reader hears it. */}
        <span className="text-xs">
          <span role="status">{done && 'Saved'}</span>
          {failed && <span role="alert" className="text-destructive">Couldn't save. Your choice was undone.</span>}
          {!done && !failed && <span className="text-muted-foreground">Picks the band when a salary is split by location.</span>}
        </span>
      </>
    )}</Field>
  );
}

function PrefsForm({ initial, homeCity }: { initial: Partial<Preferences>; homeCity: string | null }) {
  const put = usePatchProfile();
  const track = useLostSave();
  const [f, setF] = useState({
    minSalary: initial.minSalary ?? '', workMode: initial.workMode ?? DEFAULT_WORK_MODE, locations: (initial.locations ?? []).join(', '),
    titles: initial.titles ?? '', companySize: initial.companySize ?? '', preferredTech: (initial.preferredTech ?? []).join(', '), note: initial.note ?? '',
  });
  const [chips, setChips] = useState(initial.dealbreakers ?? []);
  // The values it opened with, then the ones it last saved: a save sends only what differs from these.
  const sent = (v: typeof f) => ({ ...v, workMode: v.workMode as Preferences['workMode'], locations: list(v.locations), preferredTech: list(v.preferredTech) });
  const [opened] = useState(() => ({ fields: sent(f), chips }));
  const base = useRef(opened);
  const [draft, setDraft] = useState('');
  // One "Saved" at a time, whichever save finished last: Home city's own, or the preferences'.
  const [flash, setFlash] = useState<{ by: 'city' | 'prefs' } | null>(null); // a new object per save, so a second save restarts the clock
  const saved = flash?.by ?? null;
  const setSaved = (by: 'city' | 'prefs' | null) => setFlash(by && { by });
  useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(null), 2500); return () => clearTimeout(t); }, [flash]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((o) => ({ ...o, [k]: e.target.value }));

  // Trim, ignore empties, dedupe case-insensitively.
  const withChip = (cur: string[], raw: string) => {
    const v = raw.trim();
    return !v || cur.some((c) => c.toLowerCase() === v.toLowerCase()) ? cur : [...cur, v];
  };
  const add = () => { setChips((c) => withChip(c, draft)); setDraft(''); };
  const save = () => {
    const dealbreakers = withChip(chips, draft); // text typed but not yet added must not be lost
    setChips(dealbreakers); setDraft('');
    const next = { fields: sent(f), chips: dealbreakers };
    const was = base.current;
    const fields = Object.fromEntries(Object.entries(next.fields).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(was.fields[k as keyof typeof f])));
    const add = next.chips.filter((c) => !was.chips.includes(c));
    const remove = was.chips.filter((c) => !next.chips.includes(c));
    put.mutateAsync({ preferences: { ...fields, ...((add.length || remove.length) && { dealbreakers: { add, remove } }) } })
      .then(() => { base.current = next; setSaved('prefs'); }, track('prefs-save', "Couldn't save your preferences. Nothing was changed.").failed);
  };

  return (
    <Box id="preferences" title="Preferences" hint="Dealbreakers cap the fit score at 2.">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Minimum base salary">{(id) => <Input id={id} value={f.minSalary} onChange={set('minSalary')} />}</Field>
        <Field label="Work mode">{(id) => (
          <select id={id} value={f.workMode} onChange={set('workMode')} className="h-9 rounded-md border bg-transparent px-2 text-sm">
            {WORK_MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        )}</Field>
        <Field label="Locations">{(id) => <Input id={id} value={f.locations} onChange={set('locations')} />}</Field>
        <Field label="Target titles and level">{(id) => <Input id={id} value={f.titles} onChange={set('titles')} />}</Field>
        <Field label="Company size">{(id) => <Input id={id} value={f.companySize} onChange={set('companySize')} />}</Field>
        <Field label="Preferred tech">{(id) => <Input id={id} value={f.preferredTech} onChange={set('preferredTech')} />}</Field>
        <HomeCity saved={homeCity} done={saved === 'city'} setDone={(v) => setSaved(v ? 'city' : null)} />
      </div>
      <div className="mt-3 grid gap-1.5">
        <Label htmlFor="new-dealbreaker">Dealbreakers</Label>
        <div className="flex flex-wrap items-center gap-2">
          {chips.map((c) => (
            <span key={c} data-testid="chip" className="inline-flex items-center gap-1 rounded-full bg-lo-soft px-2.5 py-0.5 text-sm">{c}
              <button type="button" aria-label={`Remove ${c}`} onClick={() => setChips((x) => x.filter((y) => y !== c))}>×</button>
            </span>
          ))}
          <Input id="new-dealbreaker" aria-label="New dealbreaker" className="max-w-56" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), add())} />
          <Button type="button" size="sm" variant="outline" onClick={add}>Add</Button>
        </div>
      </div>
      <div className="mt-3 grid gap-1.5">
        <Label htmlFor="f-note">Anything else the scorer should know</Label>
        <Textarea id="f-note" rows={3} value={f.note} onChange={set('note')} />
      </div>
      <div className="mt-3 flex items-center gap-3">
        <Button onClick={save} disabled={put.isPending}>Save preferences</Button>
        <span role="status" className="text-sm empty:absolute">{saved === 'prefs' && 'Saved'}</span>
        {put.isError && <span className="text-sm text-destructive">{errText(put.error)}</span>}
      </div>
    </Box>
  );
}

// Its own save, and no stale banner: a weight is not an AI input, so the score is recomputed at read time and nothing
// is re-scored. The save leaves profile.version alone (invariant 3), so a bump would mark every scored job stale.
function WeightsCard({ saved }: { saved: ProfileData['scoreWeights'] }) {
  const put = usePatchProfile();
  const track = useLostSave(); // a save queued before leaving still runs; if it fails then, the inline error is gone, so the toast tells
  // Nothing stored yet reads all 1: the reader's default (DEFAULT_WEIGHTS), not a second copy of it.
  const [draft, setDraft] = useState<Record<BreakdownKey, string>>(() => Object.fromEntries(BREAKDOWN_KEYS.map((k) => [k, String((saved ?? DEFAULT_WEIGHTS)[k])])) as Record<BreakdownKey, string>);
  // The schema is the only holder of the 0.5 step (an input's `step` attribute holds nothing), and it refuses an empty
  // field as NaN, so a cleared input fails the save with its own error instead of storing 0.
  const parsed = scoreWeights.safeParse(Object.fromEntries(BREAKDOWN_KEYS.map((k) => [k, draft[k].trim() === '' ? NaN : Number(draft[k])])));
  // 0 also when all six are 0: no share is claimed then, the same safe side as an invalid draft.
  // ponytail: the shares are the DRAFT's, and only while all six are valid - one wrong field hides all six rather than
  // showing a total that cannot be true. Ceiling: no partial readout while typing. Upgrade: divide by each field's own
  // value when it is finite, if a live per-field share is wanted.
  const total = parsed.success ? BREAKDOWN_KEYS.reduce((s, k) => s + parsed.data[k], 0) : 0;
  const errId = useId();
  const base = useRef(saved ?? DEFAULT_WEIGHTS); // opened with, then last saved: a save sends only the weights that differ
  // A3: the schema names the field it refused, so only that field is marked invalid and described by the error; a valid weight
  // beside it is left alone (main's per-field convention, 93c118456). A server refusal is save-level, not one of these fields.
  const bad = parsed.success ? null : parsed.error;
  const refused = (k: BreakdownKey) => !!bad?.issues.some((i) => i.path[0] === k);
  const save = () => {
    if (!parsed.success) return; // the error line is already showing; nothing is sent, so no partial map is stored
    const next = parsed.data;
    const changed = Object.fromEntries(BREAKDOWN_KEYS.filter((k) => next[k] !== base.current[k]).map((k) => [k, next[k]]));
    put.mutateAsync({ scoreWeights: changed }).then(() => { base.current = next; }, track('weights-save', "Couldn't save your score weights. Nothing was changed.").failed);
  };
  return (
    <Box title="Score weights">
      <div className="grid gap-2 sm:grid-cols-2">
        {BREAKDOWN_KEYS.map((k) => (
          <div key={k} className="flex items-center gap-2">
            <Label htmlFor={`weight-${k}`} className="flex-1">{SCORE_LABEL[k]}</Label>
            <Input id={`weight-${k}`} type="number" min={0} max={5} step={0.5} className="w-20" aria-invalid={refused(k) || undefined} aria-describedby={refused(k) ? errId : undefined}
              value={draft[k]} onChange={(e) => setDraft((o) => ({ ...o, [k]: e.target.value }))} />
            <span className="w-32 text-xs text-muted-foreground">{parsed.success && total > 0 ? `${Math.round((parsed.data[k] / total) * 100)}% of the score` : ''}</span>
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <Button onClick={save} disabled={put.isPending}>{put.isPending ? 'Saving…' : 'Save weights'}</Button>
        {/* Every status region stays mounted, so a screen reader hears its text arrive; empty, it takes no room. */}
        <span role="status" className="text-sm empty:absolute">{put.isSuccess && 'Saved'}</span>
        {!parsed.success ? <span id={errId} role="alert" className="text-sm text-destructive">Enter a number from 0 to 5 for each criterion, in steps of 0.5.</span>
          : put.isError ? <span id={errId} role="alert" className="text-sm text-destructive">{errText(put.error)}</span> : null}
      </div>
      <p className="mt-2 text-sm text-muted-foreground">Changes apply to the scores straight away.</p>
    </Box>
  );
}

const LINE_DEBOUNCE_MS = 300;
const validLine = (v: string) => AutoDismiss.shape.below.safeParse(Number(v)).success; // '' is 0: refused

const ANSWER_PAGE = 10;
const pill = 'rounded-full px-2 py-px text-xs font-semibold';

/** Row 2 of the card: the switch and the least confidence that moves a copy. The number saves on Enter or when it loses focus. */
function DupRow({ saved }: { saved: DupAuto }) {
  const put = usePatchProfile();
  const track = useLostSave();
  const [draft, setDraft] = useState<string | null>(null);
  const sent = useRef<Partial<DupAuto>>({}); // what is on its way, shown until it lands
  const shown = put.isPending ? { ...saved, ...sent.current } : saved;
  const valid = (v: string) => DupAuto.shape.min.safeParse(Number(v)).success; // '' and blanks read as 0: refused
  const invalid = draft !== null && !valid(draft);
  const statusId = useId();
  const save = (dupAuto: Partial<DupAuto>) => {
    sent.current = { ...(put.isPending && sent.current), ...dupAuto };
    setDraft(null);
    const s = track('dup-auto-save', "Couldn't save your copies setting. Your change was undone.");
    // A number saved behind a switch does not carry it, and the card then shows that save's own outcome.
    put.mutateAsync({ dupAuto }).catch(() => (!s.newest() && 'enabled' in dupAuto ? toast.error("Couldn't save your copies switch. Your change was undone.", { id: 'dup-auto-switch' }) : s.failed()));
  };
  const commit = () => { if (draft !== null && valid(draft) && Number(draft) !== shown.min) save({ min: Number(draft) }); else if (draft !== null && !invalid) setDraft(null); };
  const failing = invalid || put.isError;
  return (
    <>
      <div className="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-2.5 border-t pt-3.5 text-sm">
        <button type="button" role="switch" aria-checked={shown.enabled} aria-label="Move copies automatically" aria-disabled={put.isPending || undefined} aria-describedby={put.isError && !invalid ? statusId : undefined}
          onClick={() => { if (!put.isPending) save({ enabled: !shown.enabled }); }}
          className="relative h-[22px] w-10 flex-none rounded-full bg-input transition-colors after:absolute after:left-[3px] after:top-[3px] after:size-4 after:rounded-full after:bg-white after:transition-[left] aria-checked:bg-primary aria-checked:after:left-[21px] aria-disabled:opacity-50" />
        <Label htmlFor="dup-min">Move copies when the AI is at least</Label>
        <Input id="dup-min" type="number" min={50} max={100} className="w-20" disabled={!shown.enabled}
          aria-invalid={invalid} aria-describedby={failing ? statusId : undefined} value={draft ?? String(shown.min)}
          onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />
        <span className="text-muted-foreground">% sure</span>
        <span id={statusId} role="status" className="text-sm empty:absolute">
          {invalid ? <span className="text-destructive">Enter a whole number from 50 to 100.</span> : put.isPending ? <span className="text-muted-foreground">Saving…</span> : put.isError ? <span className="text-destructive">Couldn't save. Your change was undone.</span> : put.isSuccess ? <span className="text-hi">Saved</span> : null}
        </span>
      </div>
      <p className="mt-2.5 text-sm text-muted-foreground">{shown.enabled ? copy.copies.settingsNote : copy.copies.settingsOff}</p>
    </>
  );
}

/** How the AI's confident calls compared with the user's answers: collapsed, the 10 newest when opened, 10 more at a time. */
function Answers({ answers }: { answers: DupAnswer[] }) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(ANSWER_PAGE);
  const n = answers.length;
  const right = answers.filter((a) => a.same).length;
  const head = <b className="font-semibold">How your answers compare</b>;
  return (
    <div className="mt-3.5 border-t pt-3.5 text-sm">
      {n < ANSWER_PAGE ? (
        <>{head}<p role="status" className="mt-2 text-muted-foreground">{copy.copies.notEnough(n, ANSWER_PAGE)}</p></>
      ) : (
        <>
          <button type="button" aria-expanded={open} aria-controls="dup-answers" onClick={() => setOpen(!open)} className="flex items-center gap-2 text-left">
            <svg aria-hidden width="14" height="14" viewBox="0 0 16 16" className={cn('transition-transform', open && 'rotate-90')}><path d="M5 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
            {head}
            <span className={cn(pill, right === n ? 'bg-hi-soft text-hi' : 'bg-mid-soft text-mid')}>{copy.copies.record(n, right)}</span>
          </button>
          {open && (
            <div id="dup-answers" className="mt-2">
              <ul>
                {answers.slice(0, shown).map((a) => (
                  <li key={`${a.jobId}-${a.at}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 border-b py-1.5 last:border-0">
                    <b className="font-semibold wrap-anywhere">{a.company} - {a.title}</b>
                    <span className={cn(pill, 'row-span-2 self-center', a.same ? 'bg-hi-soft text-hi' : 'bg-lo-soft text-lo')}>{a.same ? 'You agreed' : 'You disagreed'}</span>
                    <span className="text-xs text-muted-foreground">{copy.copies.answerLine(a.confidence, shortDate(a.at))}</span>
                  </li>
                ))}
              </ul>
              {shown < n ? <Button size="sm" variant="outline" className="mt-2" onClick={() => setShown(shown + ANSWER_PAGE)}>Load more</Button> : <p className="mt-2 text-[13px] text-muted-foreground">{copy.copies.showingAll(n)}</p>}
            </div>
          )}
        </>
      )}
      <p className="mt-1.5 text-[13px] text-muted-foreground">{copy.copies.answersKept}</p>
    </div>
  );
}

function AutoDismissCard({ saved, dup, answers }: { saved: AutoDismiss; dup: DupAuto; answers: DupAnswer[] }) {
  const put = usePatchProfile();
  const sweep = useAutoDismissNow();
  const { data } = useJobs();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null); // the typed line until it is saved (or while it is invalid)
  // While a save is in flight show the value being saved; otherwise the profile's saved value, so a failed save reverts by itself.
  const sent = useRef<Partial<AutoDismiss>>({});
  const shown = put.isPending ? { ...saved, ...sent.current } : saved;
  const invalid = draft !== null && !validLine(draft);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const track = useLostSave();
  // mutateAsync, not mutate's callbacks: those never fire once the card is gone, and a line saved after leaving must still report a failure.
  const save = (autoDismiss: Partial<AutoDismiss>) => {
    sent.current = { ...(put.isPending && sent.current), ...autoDismiss };
    clearTimeout(timer.current); setDraft(null); sweep.reset();
    const s = track('auto-dismiss-save', "Couldn't save your auto-dismiss setting. Your change was undone.");
    put.mutateAsync({ autoDismiss }).catch(() => (!s.newest() && ('enabled' in autoDismiss || 'quiet' in autoDismiss) ? toast.error("Couldn't save your auto-dismiss switch. Your change was undone.", { id: 'auto-dismiss-switch' }) : s.failed()));
  };
  // The line saves 300 ms after the last keystroke, so typing 10 never saves 1 first. A line still waiting is saved
  // with a switch change, and its timer still fires after the card unmounts.
  const withDraft = (s: Partial<AutoDismiss>) => (draft !== null && validLine(draft) ? { ...s, below: Number(draft) } : s);
  const flush = useRef(() => undefined as void);
  flush.current = () => { if (draft !== null && validLine(draft)) save(withDraft({})); };
  const change = (v: string) => { setDraft(v); clearTimeout(timer.current); if (validLine(v)) timer.current = setTimeout(() => flush.current(), LINE_DEBOUNCE_MS); };
  const n = (data?.jobs ?? []).filter((j) => !protectedApplying(j) && belowLine(j, saved)).length; // the SAVED line, never the field; the server skips any job with an open run
  // On any failure refetch the profile: a 409 means the saved line moved, and the count must follow it.
  const dismiss = () => {
    const s = track('auto-dismiss-sweep', "Couldn't dismiss the jobs below your line. Nothing was moved.");
    sweep.mutateAsync(saved.below).catch(() => { void qc.invalidateQueries({ queryKey: ['profile'] }); s.failed(); });
  };
  // Resend only a plain failure at the line still saved; a 409 or a moved line clears the error so the fresh count shows first.
  const retry = () => (sweep.variables === saved.below && !(sweep.error instanceof ApiError && sweep.error.status === 409) ? dismiss() : sweep.reset());
  const busy = sweep.isPending || put.isPending || draft !== null; // never sweep at a line that is still being typed or saved
  const status = invalid ? <span className="text-destructive">Enter a whole number from 1 to 10.</span>
    : put.isPending ? <span className="text-muted-foreground">Saving…</span>
    : put.isError ? <span className="text-destructive">Couldn't save. Your change was undone.</span>
    : put.isSuccess ? <span className="text-hi">Saved</span> : null;
  const statusId = useId();
  const quietHint = useId();
  const failing = invalid || put.isError; // the status line holds an error: the switch and the number point at it (Saving… and Saved are not errors)
  const callout = 'mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-lg bg-mid-soft px-3.5 py-2.5 text-sm';
  return (
    <Box id="auto-dismiss" title="Auto-dismiss" hint={copy.copies.autoDismissHint}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 text-sm">
        <button type="button" role="switch" aria-checked={shown.enabled} aria-label="Auto-dismiss low scores" aria-disabled={put.isPending || undefined} aria-describedby={put.isError && !invalid ? statusId : undefined}
          onClick={() => { if (!put.isPending) save(withDraft({ enabled: !shown.enabled })); }}
          className="relative h-[22px] w-10 flex-none rounded-full bg-input transition-colors after:absolute after:left-[3px] after:top-[3px] after:size-4 after:rounded-full after:bg-white after:transition-[left] aria-checked:bg-primary aria-checked:after:left-[21px] aria-disabled:opacity-50" />
        <Label htmlFor="ad-below">Dismiss jobs scoring below</Label>
        <Input id="ad-below" type="number" min={1} max={10} aria-label="Dismiss below" className="w-18" disabled={!shown.enabled}
          aria-invalid={invalid} aria-describedby={failing ? statusId : undefined} value={draft ?? String(shown.below)} onChange={(e) => change(e.target.value)} />
        <span className="text-muted-foreground">out of 10</span>
        {/* Every status region here stays mounted, so a screen reader hears its text arrive; empty, it takes no room in the row. */}
        <span id={statusId} role="status" className="empty:absolute">{status}</span>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <button type="button" role="switch" aria-checked={shown.quiet} aria-label="Skip confirmation for auto-dismissed jobs" aria-describedby={`${quietHint}${put.isError && !invalid ? ` ${statusId}` : ''}`} aria-disabled={!shown.enabled || put.isPending || undefined}
          onClick={() => { if (shown.enabled && !put.isPending) save(withDraft({ quiet: !shown.quiet })); }}
          className="relative h-[22px] w-10 flex-none rounded-full bg-input transition-colors after:absolute after:left-[3px] after:top-[3px] after:size-4 after:rounded-full after:bg-white after:transition-[left] aria-checked:bg-primary aria-checked:after:left-[21px] aria-disabled:opacity-50" />
        <span>Skip confirmation</span>
        <span id={quietHint} className="text-muted-foreground">Jobs dismissed for a low score go straight to Finished instead of waiting under Filtered.</span>
      </div>
      <p className="mt-2.5 text-sm text-muted-foreground">
        {!saved.enabled ? 'Off. Nothing is dismissed.' : n > 0 ? 'Applies to jobs scored from now on, and to re-scores.' : `Applies to jobs scored from now on. No Inbox job scores below ${saved.below} right now.`}
      </p>
      {sweep.isError && draft === null ? (
        <div className={callout}>
          <span role="alert" className="text-destructive">Couldn't dismiss them: {errText(sweep.error)}. Nothing was moved.</span>
          <Button size="sm" variant="outline" onClick={retry}>Try again</Button>
        </div>
      ) : n > 0 && draft === null ? (
        <div className={callout}>
          <span>{plural(n, 'job')} in your Inbox already score below {saved.below}.</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={dismiss}>{sweep.isPending ? 'Dismissing…' : `Dismiss ${n} now`}</Button>
        </div>
      ) : null}
      <div role="status">{sweep.isSuccess && !(n > 0 && draft === null) && <div className={callout}>Moved {plural(sweep.data.moved, 'job')} to Finished as Abandoned.</div>}</div>
      <DupRow saved={dup} />
      <Answers answers={answers} />
    </Box>
  );
}

const AFTER_MOVE: [AfterMove, string][] = [['stay', 'Stay on the job'], ['close', 'Close the job'], ['next', 'Go to the next job']];
function JobDetailBox() {
  const [v, setV] = useState(readAfterMove);
  return (
    <Box title="Job detail">
      <RadioGroup aria-labelledby="after-move-label" value={v} onValueChange={(x) => { const a = x as AfterMove; setV(a); saveAfterMove(a); }}>
        <p id="after-move-label" className="mb-1 text-sm font-medium">After moving a job</p>
        {AFTER_MOVE.map(([k, label]) => (
          <div key={k} className="flex items-center gap-2 text-sm"><RadioGroupItem value={k} id={`after-move-${k}`} /><Label htmlFor={`after-move-${k}`}>{label}</Label></div>
        ))}
      </RadioGroup>
    </Box>
  );
}

export function ProfilePage() {
  const { data: p, isError } = useProfile();
  const rescore = useRescoreStale();
  const dismissAll = useStaleOkAll();
  const applyOn = useApplyEnabled(); // off: the details box is hidden, the data is kept
  if (isError && !p) return <div className="p-4 text-sm">Couldn't load your profile.</div>;
  if (!p) return <div className="p-4"><Skeleton className="h-40 w-full" /></div>;
  return (
    <div className="w-full">
      <div role="status">{p.staleCount + p.unscoredCount > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2.5 rounded-lg bg-mid-soft px-3.5 py-2.5 text-sm">
          {p.staleCount > 0 && <span>{copy.staleScores(p.staleCount)}</span>}
          {p.unscoredCount > 0 && <span>{copy.unscoredJobs(p.unscoredCount)}</span>}
          {p.staleCount > 0 && <Button size="sm" variant="outline" disabled={dismissAll.isPending} onClick={() => dismissAll.mutate(undefined)}>{copy.staleOk.all}</Button>}
          <Button size="sm" disabled={rescore.isPending} onClick={() => rescore.mutate(undefined)}>{p.staleCount > 0 ? 'Re-score' : 'Score'} {plural(p.staleCount + p.unscoredCount, 'job')}</Button>
        </div>
      )}</div>
      <Resume p={p} />
      <PrefsForm initial={p.preferences} homeCity={p.homeCity} />
      <WeightsCard saved={p.scoreWeights} />
      <AutoDismissCard saved={p.autoDismiss} dup={p.dupAuto ?? DUP_AUTO_DEFAULT} answers={p.dupAnswers ?? []} />
      <Box id="learning" title={copy.learning.title} hint={copy.learning.hint}><Learning /></Box>
      {applyOn && <Box id="application-details" title="Application details" hint="What the agent puts in application forms. Blanks are asked when a form needs them."><ApplicationDetails p={p} /></Box>}
      <Box id="saved-answers" title="Saved answers" hint={applyOn ? 'Answers you gave the agent. It uses them on the next application that asks the same thing, and tells you when it does. Essays are never saved.' : 'Answers you saved earlier. Essays are never saved.'}><SavedAnswers /></Box>
      <JobDetailBox />
    </div>
  );
}
