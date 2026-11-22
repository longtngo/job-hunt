import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AutoDismiss, belowLine, copy, DEFAULT_WORK_MODE, LINKEDIN_MAX, type Preferences, type ProfileData } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { ApiError } from '@/api/client';
import { useAutoDismissNow, useJobs, useLinkedinText, usePutProfile, useProfile, useRescoreStale, useUploadLinkedin, useUploadResume } from '@/api/hooks';
import { doneHideDays } from '@/features/board/doneFilter';
import { plural } from '@/lib/format';

const DAYS_KEY = 'jh.doneHideDays';
const date = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const Box = ({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) => (
  <section className="mb-4 rounded-xl border bg-card p-4">
    <h2 className="text-base font-semibold">{title}</h2>
    {hint && <p className="mb-3 text-sm text-muted-foreground">{hint}</p>}
    {children}
  </section>
);
const Field = ({ label, children }: { label: string; children: (id: string) => React.ReactNode }) => (
  <div className="grid gap-1.5"><Label htmlFor={`f-${label}`}>{label}</Label>{children(`f-${label}`)}</div>
);

function Linkedin({ p }: { p: ProfileData }) {
  const up = useUploadLinkedin();
  const put = usePutProfile();
  const file = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null); // null: the paste box is closed
  const txt = useLinkedinText(open);
  const has = p.linkedinChars > 0;
  const busy = up.isPending || put.isPending;
  const err = up.isError ? up.error : put.isError ? put.error : null;
  // Each action starts clean: an earlier upload or save error must not outlive a later success or a Cancel.
  const clear = () => { up.reset(); put.reset(); };
  const upload = (f: File) => { clear(); up.mutate(f); };
  const save = (linkedinText: string | null, done: () => void) => { clear(); put.mutate({ linkedinText }, { onSuccess: done }); };
  const remove = () => { if (window.confirm('Remove your LinkedIn profile text? Fit scores will use your resume and preferences only.')) save(null, () => setOpen(false)); };
  const tooLong = (draft?.length ?? 0) > LINKEDIN_MAX;
  return (
    <Box
      title="LinkedIn profile"
      hint={`Optional: your resume is enough. Adds detail for fit scoring. ${has && p.linkedinImportedAt ? `Added ${date(p.linkedinImportedAt)} (${p.linkedinChars} characters).` : 'Not added.'}`}
    >
      <p className="mb-3 text-sm text-muted-foreground">To get the PDF: on LinkedIn, open your profile, click More, then Save to PDF.</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" disabled={busy} onClick={() => file.current?.click()}>{up.isPending ? 'Uploading…' : has ? 'Replace PDF' : 'Upload PDF'}</Button>
        <input ref={file} type="file" className="sr-only" tabIndex={-1} aria-label="LinkedIn PDF" accept=".pdf,.docx" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
        {draft === null && <Button variant="outline" disabled={busy} onClick={() => setDraft('')}>Paste text</Button>}
        {has && <Button variant="ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide text' : 'View text'}</Button>}
        {has && <Button variant="ghost" disabled={busy} onClick={remove}>Remove</Button>}
        {err && <span className="text-sm text-destructive">{errText(err)}</span>}
      </div>
      {draft !== null && (
        <div className="mt-3 grid gap-2">
          <Textarea aria-label="LinkedIn profile text" rows={8} value={draft} placeholder="Paste your LinkedIn profile here: About, Experience, Skills." onChange={(e) => setDraft(e.target.value)} />
          <div className="flex gap-2">
            <Button disabled={busy || !draft.trim() || tooLong} onClick={() => save(draft, () => setDraft(null))}>{put.isPending ? 'Saving…' : 'Save text'}</Button>
            <Button variant="ghost" disabled={busy} onClick={() => { clear(); setDraft(null); }}>Cancel</Button>
            {tooLong && <span className="self-center text-sm text-destructive">Too long: at most 50,000 characters.</span>}
          </div>
        </div>
      )}
      {open && (
        <pre data-testid="linkedin-text" className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap rounded-md border bg-muted p-3 text-sm">
          {txt.isPending ? 'Loading…' : txt.isError ? errText(txt.error) : txt.data.text ?? 'Nothing added yet.'}
        </pre>
      )}
    </Box>
  );
}

function Resume({ p }: { p: ProfileData }) {
  const up = useUploadResume();
  const file = useRef<HTMLInputElement>(null);
  return (
    <Box title="Resume" hint="PDF or Word (.docx). The text is used for fit scoring.">
      <div className="flex flex-wrap items-center gap-3">
        <span className="rounded-full bg-muted px-2.5 py-0.5 text-sm">{p.resumeFile ?? 'No resume yet'}</span>
        <Button variant="outline" disabled={up.isPending} onClick={() => file.current?.click()}>{up.isPending ? 'Uploading…' : p.resumeFile ? 'Replace' : 'Upload resume'}</Button>
        <input ref={file} type="file" className="sr-only" tabIndex={-1} aria-label="Resume file" accept=".pdf,.docx" onChange={(e) => { const f = e.target.files?.[0]; if (f) up.mutate(f); e.target.value = ''; }} />
        {up.isError && <span className="text-sm text-destructive">{errText(up.error)}</span>}
      </div>
    </Box>
  );
}

const WORK_MODES: [Preferences['workMode'], string][] = [['remote-or-hybrid', 'Remote or hybrid'], ['remote-only', 'Remote only'], ['any', 'Any']];

function PrefsForm({ initial }: { initial: Partial<Preferences> }) {
  const put = usePutProfile();
  const [f, setF] = useState({
    minSalary: initial.minSalary ?? '', workMode: initial.workMode ?? DEFAULT_WORK_MODE, locations: (initial.locations ?? []).join(', '),
    titles: initial.titles ?? '', companySize: initial.companySize ?? '', preferredTech: (initial.preferredTech ?? []).join(', '), note: initial.note ?? '',
  });
  const [chips, setChips] = useState(initial.dealbreakers ?? []);
  const [draft, setDraft] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (!saved) return; const t = setTimeout(() => setSaved(false), 2500); return () => clearTimeout(t); }, [saved]);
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
    put.mutate({ preferences: { ...f, workMode: f.workMode as Preferences['workMode'], locations: list(f.locations), preferredTech: list(f.preferredTech), dealbreakers } }, { onSuccess: () => setSaved(true) });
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
        {saved && <span role="status" className="text-sm">Saved</span>}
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
  const save = (autoDismiss: AutoDismiss) => { clearTimeout(timer.current); setDraft(null); sweep.reset(); put.mutate({ autoDismiss }); };
  // The line saves 300 ms after the last keystroke, so typing 10 never saves 1 first. A line still waiting is saved
  // with a switch change, and its timer still fires after the card unmounts.
  const withDraft = (s: AutoDismiss) => (draft !== null && validLine(draft) ? { ...s, below: Number(draft) } : s);
  const flush = useRef(() => undefined as void);
  flush.current = () => { if (draft !== null && validLine(draft)) save(withDraft(shown)); };
  const change = (v: string) => { setDraft(v); clearTimeout(timer.current); if (validLine(v)) timer.current = setTimeout(() => flush.current(), LINE_DEBOUNCE_MS); };
  const n = (data?.jobs ?? []).filter((j) => belowLine(j, saved)).length; // the SAVED line, never the field
  // On any failure refetch the profile: a 409 means the saved line moved, and the count must follow it.
  const dismiss = () => sweep.mutate(saved.below, { onError: () => qc.invalidateQueries({ queryKey: ['profile'] }) });
  // Resend only a plain failure at the line still saved; a 409 or a moved line clears the error so the fresh count shows first.
  const retry = () => (sweep.variables === saved.below && !(sweep.error instanceof ApiError && sweep.error.status === 409) ? dismiss() : sweep.reset());
  const busy = sweep.isPending || put.isPending || draft !== null; // never sweep at a line that is still being typed or saved
  const status = invalid ? <span className="text-destructive">Enter a whole number from 1 to 10.</span>
    : put.isPending ? <span className="text-muted-foreground">Saving…</span>
    : put.isError ? <span className="text-destructive">Could not save. Your change was undone.</span>
    : put.isSuccess ? <span className="text-hi">Saved</span> : null;
  const callout = 'mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-lg bg-mid-soft px-3.5 py-2.5 text-sm';
  return (
    <Box title="Auto-dismiss" hint="When a job's fit score lands below your line, it moves to Done as Abandoned, with a note saying why. Only jobs still in your Inbox.">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 text-sm">
        <button type="button" role="switch" aria-checked={shown.enabled} aria-label="Auto-dismiss low scores" disabled={put.isPending}
          onClick={() => save(withDraft({ ...shown, enabled: !shown.enabled }))}
          className="relative h-[22px] w-10 flex-none rounded-full bg-input transition-colors after:absolute after:left-[3px] after:top-[3px] after:size-4 after:rounded-full after:bg-white after:transition-[left] aria-checked:bg-primary aria-checked:after:left-[21px] disabled:opacity-50" />
        <Label htmlFor="ad-below">Dismiss jobs scoring below</Label>
        <Input id="ad-below" type="number" min={1} max={10} aria-label="Dismiss below" className="w-18" disabled={!shown.enabled}
          aria-invalid={invalid} value={draft ?? String(shown.below)} onChange={(e) => change(e.target.value)} />
        <span className="text-muted-foreground">out of 10</span>
        {status && <span role="status">{status}</span>}
      </div>
      <p className="mt-2.5 text-sm text-muted-foreground">
        {!saved.enabled ? 'Off. Nothing is dismissed.' : n > 0 ? 'Applies to jobs scored from now on, and to re-scores.' : `Applies to jobs scored from now on. No Inbox job scores below ${saved.below} right now.`}
      </p>
      {sweep.isError && draft === null ? (
        <div className={callout}>
          <span role="alert" className="text-destructive">Could not dismiss them: {errText(sweep.error)}. Nothing was moved.</span>
          <Button size="sm" variant="outline" onClick={retry}>Try again</Button>
        </div>
      ) : n > 0 && draft === null ? (
        <div className={callout}>
          <span>{plural(n, 'job')} in your Inbox already score below {saved.below}.</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={dismiss}>{sweep.isPending ? 'Dismissing…' : `Dismiss ${n} now`}</Button>
        </div>
      ) : sweep.isSuccess && <div role="status" className={callout}>Moved {plural(sweep.data.moved, 'job')} to Done as Abandoned.</div>}
    </Box>
  );
}

function Board() {
  const [days, setDays] = useState(() => String(doneHideDays()));
  const change = (v: string) => {
    setDays(v);
    // Only a positive integer is stored (what doneHideDays accepts); anything else leaves the stored value alone.
    if (/^[1-9]\d*$/.test(v)) try { localStorage.setItem(DAYS_KEY, v); } catch { /* storage unavailable: the setting just does not persist */ }
  };
  return (
    <Box title="Board">
      <Label htmlFor="days" className="mb-1.5">Hide finished jobs after this many days in Done</Label>
      <Input id="days" type="number" min={1} className="w-28" value={days} onChange={(e) => change(e.target.value)} />
    </Box>
  );
}

export function ProfilePage() {
  const { data: p, isError } = useProfile();
  const rescore = useRescoreStale();
  if (isError && !p) return <div className="p-4 text-sm">Could not load your profile.</div>;
  if (!p) return <div className="p-4"><Skeleton className="h-40 w-full" /></div>;
  return (
    <div className="mx-auto w-full max-w-3xl p-4">
      {p.staleCount + p.unscoredCount > 0 && (
        <div role="status" className="mb-4 flex flex-wrap items-center gap-2.5 rounded-lg bg-mid-soft px-3.5 py-2.5 text-sm">
          {p.staleCount > 0 && <span>{copy.staleScores(p.staleCount)}</span>}
          {p.unscoredCount > 0 && <span>{copy.unscoredJobs(p.unscoredCount)}</span>}
          <Button size="sm" disabled={rescore.isPending} onClick={() => rescore.mutate(undefined)}>{p.staleCount > 0 ? 'Re-score' : 'Score'} {plural(p.staleCount + p.unscoredCount, 'job')}</Button>
        </div>
      )}
      <Linkedin p={p} />
      <Resume p={p} />
      <PrefsForm initial={p.preferences} />
      <AutoDismissCard saved={p.autoDismiss} />
      <Board />
    </div>
  );
}
