import { useEffect, useRef, useState } from 'react';
import { copy, DEFAULT_WORK_MODE, type Preferences, type ProfileData } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useImportLinkedin, useLinkedinText, usePutProfile, useProfile, useRescoreStale, useUploadResume } from '@/api/hooks';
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
  const imp = useImportLinkedin();
  const done = imp.data?.state === 'done';
  const [open, setOpen] = useState(false);
  const txt = useLinkedinText(open);
  return (
    <Box title="LinkedIn profile" hint={p.linkedinImportedAt ? `Read from your own logged-in browser. Imported ${date(p.linkedinImportedAt)} (${p.linkedinChars} characters).` : 'Not imported yet.'}>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" disabled={imp.isPending} onClick={() => imp.mutate(undefined)}>{imp.isPending ? 'Importing…' : `${p.linkedinChars > 0 ? 'Re-import' : 'Import'} from LinkedIn`}</Button>
        {(p.linkedinChars > 0 || open) && <Button variant="ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide imported text' : 'View imported text'}</Button>}
        {done && <span className="text-sm">Imported.</span>}
        {imp.data?.state === 'login_needed' && <span className="text-sm">{imp.data.message}</span>}
        {imp.isError && <span className="text-sm text-destructive">{errText(imp.error)}</span>}
      </div>
      {open && (
        <pre data-testid="linkedin-text" className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap rounded-md border bg-muted p-3 text-sm">
          {txt.isPending ? 'Loading…' : txt.isError ? errText(txt.error) : txt.data.text ?? 'Nothing imported yet.'}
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
      <Board />
    </div>
  );
}
