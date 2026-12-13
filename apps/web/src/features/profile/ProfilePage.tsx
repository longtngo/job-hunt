import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AutoDismiss, belowLine, protectedApplying, copy, DEFAULT_WORK_MODE, HOME_CITY_NAMES, type Preferences, type ProfileData } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { ApiError } from '@/api/client';
import { useAutoDismissNow, useJobs, useLostSave, usePutProfile, useProfile, useRescoreStale, useUploadResume } from '@/api/hooks';
import { doneHideDays } from '@/features/board/doneFilter';
import { plural } from '@/lib/format';
import { ApplicationDetails } from './ApplicationDetails';
import { Learning } from './Learning';
import { SavedAnswers } from './SavedAnswers';

const DAYS_KEY = 'jh.doneHideDays';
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
  const put = usePutProfile();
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
  const put = usePutProfile();
  const track = useLostSave();
  const [f, setF] = useState({
    minSalary: initial.minSalary ?? '', workMode: initial.workMode ?? DEFAULT_WORK_MODE, locations: (initial.locations ?? []).join(', '),
    titles: initial.titles ?? '', companySize: initial.companySize ?? '', preferredTech: (initial.preferredTech ?? []).join(', '), note: initial.note ?? '',
  });
  const [chips, setChips] = useState(initial.dealbreakers ?? []);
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
    put.mutateAsync({ preferences: { ...f, workMode: f.workMode as Preferences['workMode'], locations: list(f.locations), preferredTech: list(f.preferredTech), dealbreakers } })
      .then(() => setSaved('prefs'), track('prefs-save', "Couldn't save your preferences. Nothing was changed.").failed);
  };

  return (
    <Box title="Preferences" hint="Dealbreakers cap the fit score at 2.">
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

const LINE_DEBOUNCE_MS = 300;
const validLine = (v: string) => AutoDismiss.shape.below.safeParse(Number(v)).success; // '' is 0: refused

function AutoDismissCard({ saved }: { saved: AutoDismiss }) {
  const put = usePutProfile();
  const sweep = useAutoDismissNow();
  const { data } = useJobs();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null); // the typed line until it is saved (or while it is invalid)
  // While a save is in flight show the value being saved; otherwise the profile's saved value, so a failed save reverts by itself.
  const shown = put.isPending && put.variables.autoDismiss ? put.variables.autoDismiss : saved;
  const invalid = draft !== null && !validLine(draft);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const track = useLostSave();
  // mutateAsync, not mutate's callbacks: those never fire once the card is gone, and a line saved after leaving must still report a failure.
  const save = (autoDismiss: AutoDismiss) => {
    clearTimeout(timer.current); setDraft(null); sweep.reset();
    put.mutateAsync({ autoDismiss }).catch(track('auto-dismiss-save', "Couldn't save your auto-dismiss setting. Your change was undone.").failed);
  };
  // The line saves 300 ms after the last keystroke, so typing 10 never saves 1 first. A line still waiting is saved
  // with a switch change, and its timer still fires after the card unmounts.
  const withDraft = (s: AutoDismiss) => (draft !== null && validLine(draft) ? { ...s, below: Number(draft) } : s);
  const flush = useRef(() => undefined as void);
  flush.current = () => { if (draft !== null && validLine(draft)) save(withDraft(shown)); };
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
  const failing = invalid || put.isError; // the status line holds an error: the switch and the number point at it (Saving… and Saved are not errors)
  const callout = 'mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-lg bg-mid-soft px-3.5 py-2.5 text-sm';
  return (
    <Box title="Auto-dismiss" hint="When a job's fit score lands below your line, it moves to Done as Abandoned, with a note saying why. Only jobs still in your Inbox.">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 text-sm">
        <button type="button" role="switch" aria-checked={shown.enabled} aria-label="Auto-dismiss low scores" aria-disabled={put.isPending || undefined} aria-describedby={put.isError && !invalid ? statusId : undefined}
          onClick={() => { if (!put.isPending) save(withDraft({ ...shown, enabled: !shown.enabled })); }}
          className="relative h-[22px] w-10 flex-none rounded-full bg-input transition-colors after:absolute after:left-[3px] after:top-[3px] after:size-4 after:rounded-full after:bg-white after:transition-[left] aria-checked:bg-primary aria-checked:after:left-[21px] aria-disabled:opacity-50" />
        <Label htmlFor="ad-below">Dismiss jobs scoring below</Label>
        <Input id="ad-below" type="number" min={1} max={10} aria-label="Dismiss below" className="w-18" disabled={!shown.enabled}
          aria-invalid={invalid} aria-describedby={failing ? statusId : undefined} value={draft ?? String(shown.below)} onChange={(e) => change(e.target.value)} />
        <span className="text-muted-foreground">out of 10</span>
        {/* Every status region here stays mounted, so a screen reader hears its text arrive; empty, it takes no room in the row. */}
        <span id={statusId} role="status" className="empty:absolute">{status}</span>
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
      <div role="status">{sweep.isSuccess && !(n > 0 && draft === null) && <div className={callout}>Moved {plural(sweep.data.moved, 'job')} to Done as Abandoned.</div>}</div>
    </Box>
  );
}

function Board() {
  const [days, setDays] = useState(() => String(doneHideDays()));
  // A whole number of 1 or more ("007" and "10.0" too) is stored plainly, as doneHideDays reads it; anything else says so
  // and leaves the stored value alone.
  const whole = (v: string) => (v.trim() !== '' && Number.isSafeInteger(Number(v)) && Number(v) >= 1 ? String(Number(v)) : null);
  const valid = whole(days) !== null;
  const errId = useId();
  const change = (v: string) => {
    setDays(v);
    const n = whole(v);
    if (n) try { localStorage.setItem(DAYS_KEY, n); } catch { /* storage unavailable: the setting just does not persist */ }
  };
  return (
    <Box title="Board">
      <Label htmlFor="days" className="mb-1.5">Hide finished jobs after this many days in Done</Label>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
        <Input id="days" type="number" min={1} className="w-28" aria-invalid={!valid} aria-describedby={valid ? undefined : errId} value={days} onChange={(e) => change(e.target.value)} />
        <span id={errId} role="status" className="text-destructive empty:absolute">{!valid && `Enter a whole number of 1 or more. Still hiding after ${plural(doneHideDays(), 'day')}.`}</span>
      </div>
    </Box>
  );
}

export function ProfilePage() {
  const { data: p, isError } = useProfile();
  const rescore = useRescoreStale();
  if (isError && !p) return <div className="p-4 text-sm">Couldn't load your profile.</div>;
  if (!p) return <div className="p-4"><Skeleton className="h-40 w-full" /></div>;
  return (
    <div className="w-full">
      <div role="status">{p.staleCount + p.unscoredCount > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2.5 rounded-lg bg-mid-soft px-3.5 py-2.5 text-sm">
          {p.staleCount > 0 && <span>{copy.staleScores(p.staleCount)}</span>}
          {p.unscoredCount > 0 && <span>{copy.unscoredJobs(p.unscoredCount)}</span>}
          <Button size="sm" disabled={rescore.isPending} onClick={() => rescore.mutate(undefined)}>{p.staleCount > 0 ? 'Re-score' : 'Score'} {plural(p.staleCount + p.unscoredCount, 'job')}</Button>
        </div>
      )}</div>
      <Resume p={p} />
      <PrefsForm initial={p.preferences} homeCity={p.homeCity} />
      <AutoDismissCard saved={p.autoDismiss} />
      <Box id="learning" title={copy.learning.title} hint={copy.learning.hint}><Learning /></Box>
      <Box id="application-details" title="Application details" hint="What the agent puts in application forms. Blanks are asked when a form needs them."><ApplicationDetails p={p} /></Box>
      <Box id="saved-answers" title="Saved answers" hint="Answers you gave the agent. It uses them on the next application that asks the same thing, and tells you when it does. Essays are never saved."><SavedAnswers /></Box>
      <Board />
    </div>
  );
}
