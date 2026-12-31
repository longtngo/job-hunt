import { useEffect, useRef, useState, useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/lib/messages';
import { endedWord, AutoDismiss, belowLine, DupAuto, DUP_AUTO_DEFAULT, type DupAnswer, BREAKDOWN_KEYS, protectedApplying, copy, DEFAULT_WEIGHTS, DEFAULT_WORK_MODE, HOME_CITY_NAMES, isPayText, PAY_TEXT_HELP, SCORE_LABEL, scoreWeights, shares, type BreakdownKey, type Preferences, type ProfileData, type JobsData, type RejectedEntry } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { api, ApiError } from '@/api/client';
import { useAutoDismissNow, useApi, useJobs, useLostSave, usePatchProfile, useProfile, useRescoreStale, useSkills, useStaleOkAll, useUploadResume, type ProfilePatch } from '@/api/hooks';
import { useDraft, useDrafts, useSave } from '@/lib/drafts';
import { plural, shortDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { focusLost } from '@/lib/return-focus';
import { useMounted } from '@/lib/use-mounted';
import { tooSoon, useRowGone } from '@/lib/too-soon';
import { AutoRead } from './AutoRead';
import { CareerEntry } from './MyCareer';
import { useUnsaved, wrongField } from './leave';
import { BOX, CONTROL, SaveBar, Section, SELECT, SettingRow, SkillsLost, toTitle, Toggle, undoable, enterSaves, undoOf, guarded, useKeepFocus, LINE_DEBOUNCE_MS } from './SettingRow';
import { StillOpen } from './StillOpen';

const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A saved choice: acts at once, says so with its Undo, and a refused one goes back by itself. `write` sends one value and resolves to
 * the one it replaced. `over`, on an Undo: the value it expects to replace (another one stored is refused). `failText`: what `error` says. */
export function useChoice<T>(id: string, label: string, write: (v: T, over?: T) => Promise<T>, stricter: (next: T) => boolean = () => false, failText = "Couldn't save. Your choice was undone.") {
  const track = useLostSave();
  const [failed, setFailed] = useState(false);
  const change = (next: T) => {
    setFailed(false);
    const s = track(`${id}-save`, `Couldn't save ${label}. Your choice was undone.`);
    const said = guarded(id, stricter(next));
    write(next).then((was) => said(label, () => write(was, next)), () => { setFailed(true); s.failed(); });
  };
  return { change, error: failed ? failText : undefined, clear: () => setFailed(false) };
}

function Resume({ p, bar, onCareer }: { p: ProfileData; bar: boolean; onCareer: () => void }) {
  const up = useUploadResume();
  const track = useLostSave();
  const file = useRef<HTMLInputElement>(null);
  return (
    <Section id="resume" title="Resume" hint="PDF or Word (.docx). Every job is compared with it.">
      <AutoRead field="autoResume" />
      <div className="flex flex-wrap items-center gap-3 border-b py-2.5 text-sm">
        <span className="min-w-0 flex-1 basis-40 wrap-anywhere">{p.resumeFile ?? 'No resume yet'}{p.resumeFile && p.resumeImportedAt != null && <span className="block text-muted-foreground">added {shortDate(new Date(p.resumeImportedAt).toISOString())}</span>}</span>
        <Button variant={p.resumeFile || bar ? 'outline' : 'default'} className={CONTROL} disabled={up.isPending} onClick={() => file.current?.click()}>{up.isPending ? 'Uploading…' : p.resumeFile ? 'Replace' : 'Upload resume'}</Button>
        <input ref={file} type="file" className="sr-only" tabIndex={-1} aria-label="Resume file" accept=".pdf,.docx" onChange={(e) => { const f = e.target.files?.[0]; if (f) up.mutateAsync(f).catch(track('resume-upload', "Couldn't upload your resume. Nothing was changed.").failed); e.target.value = ''; }} />
        {up.isError && <span role="alert" className="basis-full text-destructive">{errText(up.error)}</span>}
      </div>
      <CareerEntry onOpen={onCareer} />
    </Section>
  );
}

const WORK_MODES: [Preferences['workMode'], string][] = [['remote-or-hybrid', 'Remote or hybrid'], ['remote-only', 'Remote only'], ['any', 'Any']];

// The select is never disabled (a disabled select drops keyboard focus), so the choice is a draft that saves once, after the last change.
function HomeCity({ saved }: { saved: string | null }) {
  const put = usePatchProfile();
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const track = useLostSave(); // a save queued before leaving still runs; if it fails then, the inline error is gone, so the toast tells
  // The draft, else the profile's, so a failed save reverts by itself. A draft is cleared only by its own save settling,
  // so a newer choice queued behind it keeps showing.
  const shown = draft ?? saved ?? '';
  const change = (v: string) => {
    setDraft(v); const s = track('home-city-save', "Couldn't save your Home city. Your choice was undone."); clearTimeout(timer.current);
    // mutateAsync, not mutate's callbacks: those fire only for the newest call, and an older queued save settles on its own.
    timer.current = setTimeout(() => { put.mutateAsync({ homeCity: v || null }).then((was) => { if (s.newest()) undoable('Home city', 'home-city', () => put.mutateAsync({ homeCity: was.homeCity ?? null })); }, s.failed)
      .finally(() => s.newest() && setDraft(undefined)); }, LINE_DEBOUNCE_MS);
  };
  const failed = put.isError && draft === undefined;
  return (
    <SettingRow id="home-city" label="Home city" hint="Picks the band when a salary is split by location." error={failed ? "Couldn't save. Your choice was undone." : undefined}>
      <select id="home-city" value={shown} aria-describedby={failed ? 'home-city-h home-city-m' : 'home-city-h'} className={SELECT} onChange={(e) => change(e.target.value)}>
        <option value="">Not set</option>
        {HOME_CITY_NAMES.map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
    </SettingRow>
  );
}

const PREF_FIELDS = [['titles', 'Titles and level'], ['preferredTech', 'Technology you like'], ['locations', 'Places'], ['companySize', 'Company size']] as const;

function PrefsForm({ initial, homeCity, onBar }: { initial: Partial<Preferences>; homeCity: string | null; onBar: (shown: boolean) => void }) {
  const put = usePatchProfile();
  const track = useLostSave();
  const drafts = useDrafts<object>();
  const key = 'settings:preferences';
  const saved: Preferences = { minSalary: '', workMode: DEFAULT_WORK_MODE, locations: [], titles: '', companySize: '', preferredTech: [], dealbreakers: [], note: '', ...initial };
  const { value: f, set, clear, dirty } = useDraft(key, {
    minSalary: saved.minSalary, workMode: saved.workMode, titles: saved.titles, preferredTech: saved.preferredTech.join(', '), locations: saved.locations.join(', '), companySize: saved.companySize, note: saved.note,
    more: [] as string[], gone: [] as string[], add: '',
  });
  const flow = useSave(key, () => { clear(); toTitle(); });
  const addBox = useRef<HTMLInputElement>(null);
  // Said once a Save was asked for, not while the amount is being typed.
  const [tried, setTried] = useState(false);
  const badPay = tried && !isPayText(f.minSalary);
  const bar = dirty || flow.busy;
  useLayoutEffect(() => onBar(bar), [bar, onBar]);
  // The chips as they will be: the stored ones less those removed here, plus those added here. Trim, ignore empties, dedupe
  // case-insensitively.
  const has = (list: string[], v: string) => list.some((c) => c.trim().toLowerCase() === v.toLowerCase());
  const kept = saved.dealbreakers.filter((c) => !f.gone.includes(c));
  const chips = [...kept, ...f.more.filter((c) => !has(kept, c))];
  const withChip = (raw: string) => {
    const v = raw.trim();
    if (!v || has(chips, v)) return { more: f.more, gone: f.gone };
    // Added again after it was removed here: it is just no longer removed.
    return has(f.gone, v) ? { more: f.more, gone: f.gone.filter((c) => c.trim().toLowerCase() !== v.toLowerCase()) } : { more: [...f.more, v], gone: f.gone };
  };
  const add = () => { if (flow.busy) return; const next = withChip(f.add); set('more', next.more); set('gone', next.gone); set('add', ''); };
  const rowGone = useRowGone(chips);
  const remove = (c: string) => { if (f.more.includes(c)) set('more', f.more.filter((y) => y !== c)); else set('gone', [...f.gone, c]); };
  const save = () => new Promise<boolean>((done) => {
    if (flow.busy) return done(false);
    const all: Partial<Omit<Preferences, 'dealbreakers'>> = {
      minSalary: f.minSalary, workMode: f.workMode, titles: f.titles, companySize: f.companySize, note: f.note,
      locations: list(f.locations), preferredTech: list(f.preferredTech),
    };
    // Only the fields the person changed.
    const mine = Object.keys(drafts.get(key) ?? {});
    if (mine.includes('minSalary') && !isPayText(f.minSalary)) { setTried(true); return void wrongField(() => document.getElementById('f-minSalary')).then(done); }
    const preferences: NonNullable<ProfilePatch['preferences']> = Object.fromEntries(Object.entries(all).filter(([k]) => mine.includes(k)));
    const next = withChip(f.add); // text typed but not yet added must not be lost
    if (mine.some((k) => k === 'more' || k === 'gone' || k === 'add')) preferences.dealbreakers = { add: next.more, remove: next.gone };
    const s = track('prefs-save', "Couldn't save your preferences. Nothing was changed.");
    flow.save(() => put.mutateAsync({ preferences }), () => { clear(); toast('Saved'); done(true); }, () => { s.failed(); done(false); });
  });
  const discard = () => { flow.drop(); put.reset(); setTried(false); flushSync(clear); toTitle(); };
  useUnsaved(dirty, { name: 'Resume and preferences', busy: flow.busy, save, discard });
  const text = (k: keyof typeof f) => (e: { target: { value: string } }) => set(k, e.target.value);
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={enterSaves(dirty, save)} noValidate>
      <Section title="What you want">
        <SettingRow id="f-minSalary" label="Lowest base salary" error={badPay ? PAY_TEXT_HELP : undefined}>
          <Input id="f-minSalary" readOnly={flow.busy} className={cn('w-full bg-card', CONTROL, BOX)} aria-invalid={badPay || undefined} aria-describedby={badPay ? 'f-minSalary-m' : undefined} value={f.minSalary} onChange={text('minSalary')} />
        </SettingRow>
        {/* Part of the Save bar: it goes into the score, so one arrow key must not make every score old. Never disabled: that drops focus. */}
        <SettingRow id="work-mode" label="Work mode">
          <select id="work-mode" value={f.workMode} aria-disabled={flow.busy || undefined} className={SELECT} onChange={(e) => { if (!flow.busy) set('workMode', e.target.value as Preferences['workMode']); }}>
            {WORK_MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </SettingRow>
        {PREF_FIELDS.map(([k, label]) => <SettingRow key={k} id={`f-${k}`} label={label}><Input id={`f-${k}`} readOnly={flow.busy} className={cn('w-full bg-card', CONTROL, BOX)} value={f[k]} onChange={text(k)} /></SettingRow>)}
        <HomeCity saved={homeCity} />
        <div className="grid gap-1.5 py-2.5">
          <Label htmlFor="f-note">Anything else</Label>
          <Textarea id="f-note" rows={3} readOnly={flow.busy} className={BOX} value={f.note} onChange={text('note')} />
        </div>
      </Section>
      <Section id="preferences" title="Never show me" hint="A job that breaks one of these scores 2 at most.">
        <div className="flex flex-wrap gap-2 py-1">
          {chips.map((c) => (
            <span key={c} data-testid="chip" className="inline-flex min-w-0 items-center gap-1 rounded-full border pl-3 text-sm wrap-anywhere">{c}
              <Button type="button" variant="ghost" size="icon" className="size-9 rounded-full max-[840px]:size-11 [@media(height<480px)]:size-11" disabled={flow.busy} aria-label={`Remove ${c}`} title={`Remove ${c}`} onClick={(e) => { if (rowGone(e)) return; remove(c); addBox.current?.focus(); }}>×</Button>
            </span>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid min-w-0 flex-1 basis-40 gap-1.5">
            <Label htmlFor="new-dealbreaker">Add one</Label>
            <Input ref={addBox} id="new-dealbreaker" readOnly={flow.busy} className={cn(CONTROL, BOX)} value={f.add} onChange={text('add')} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
          </div>
          <Button type="button" variant="outline" className={CONTROL} disabled={flow.busy} onClick={add}>Add</Button>
        </div>
      </Section>
      {bar && <SaveBar name="Resume and preferences" busy={flow.busy} error={put.isError && errText(put.error)} onSave={() => void save()} onDiscard={discard} />}
    </form>
  );
}

/** Any six values: `shares` leaves out a criterion with none. */
const EVERY = Object.fromEntries(BREAKDOWN_KEYS.map((k) => [k, 0]));

const validLine = (v: string) => AutoDismiss.shape.below.safeParse(Number(v)).success; // '' is 0: refused
const validMin = (v: string) => DupAuto.shape.min.safeParse(Number(v)).success; // '' and blanks read as 0: refused

const ANSWER_PAGE = 10;
const pill = 'rounded-full px-2 py-px text-xs font-semibold';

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
              {shown < n ? <Button type="button" variant="outline" className={cn('mt-2', CONTROL)} onClick={() => setShown(shown + ANSWER_PAGE)}>Load more</Button> : <p className="mt-2 text-[13px] text-muted-foreground">{copy.copies.showingAll(n)}</p>}
            </div>
          )}
        </>
      )}
      <p className="mt-1.5 text-[13px] text-muted-foreground">{copy.copies.answersKept}</p>
    </div>
  );
}

/** Weights, the filter line and copies. Switches act at once with what is saved; the sliders and numbers wait for Save. A weight is not
 * an AI input, so no score goes stale: it is worked out again when read. `share`: the skills part of the score in percent; null with
 * the skill match off, when Skills is a weight like the others; undefined when it could not be loaded (`retry` asks again). */
function Scoring({ p, share, retry: reload, onSignIn }: { p: ProfileData; share: number | null | undefined; retry: () => void; onSignIn: () => void }) {
  // Try again goes once the share is in: focus moves on rather than dropping to the page.
  const keep = useKeepFocus();
  const put = usePatchProfile();
  const choicePut = usePatchProfile();
  const sweep = useAutoDismissNow();
  const { data } = useJobs();
  const qc = useQueryClient();
  const track = useLostSave();
  const drafts = useDrafts<object>();
  const saved = p.autoDismiss;
  const dup = p.dupAuto ?? DUP_AUTO_DEFAULT;
  const key = 'settings:scoring';
  // Nothing stored yet reads all 1: the reader's default (DEFAULT_WEIGHTS), not a second copy of it. A field per weight, so only the
  // ones moved are sent.
  const { value: f, set, clear, dirty } = useDraft(key, { ...(p.scoreWeights ?? DEFAULT_WEIGHTS), below: String(saved.below), min: String(dup.min), share: share ?? 0 });
  const flow = useSave(key, () => { clear(); toTitle(); });
  // Any save out: a switch pressed now would sit between the typed numbers and their save.
  const busy = useIsMutating({ mutationKey: ['form-save', key] }) > 0;
  const badLine = !validLine(f.below), badMin = !validMin(f.min);
  const total = BREAKDOWN_KEYS.reduce((s, k) => s + f[k], 0);
  const split = typeof share !== 'number' ? null : shares(null, EVERY, f, f.share);
  // Not loaded: what the others are left with is not known either.
  const percent = (k: BreakdownKey) => (split ? `${Math.round(split[k]!)}%` : share !== undefined && total > 0 ? `${Math.round((f[k] / total) * 100)}%` : '');
  const save = () => new Promise<boolean>((done) => {
    if (flow.busy) return done(false);
    if (badLine || badMin) return void wrongField(() => document.getElementById(badLine ? 'ad-below' : 'dup-min')).then(done);
    const mine = Object.keys(drafts.get(key) ?? {});
    const weights = BREAKDOWN_KEYS.filter((k) => mine.includes(k));
    const body = {
      ...(weights.length && { scoreWeights: scoreWeights.partial().parse(Object.fromEntries(weights.map((k) => [k, f[k]]))) }),
      ...(mine.includes('below') && { autoDismiss: { below: Number(f.below) } }),
      ...(mine.includes('min') && { dupAuto: { min: Number(f.min) } }),
      ...(mine.includes('share') && { skillShare: f.share }),
    };
    const s = track('scoring-save', "Couldn't save your scoring settings. Nothing was changed.");
    sweep.reset();
    flow.save(() => put.mutateAsync(body), () => { clear(); toast('Saved'); done(true); }, () => { s.failed(); done(false); });
  });
  const discard = () => { flow.drop(); put.reset(); flushSync(clear); toTitle(); };
  useUnsaved(dirty, { name: 'Scoring', busy: flow.busy, save, discard });

  const line = useChoice<boolean>('ad-on', 'Filter out low scores', (enabled, over) => choicePut.mutateAsync({ autoDismiss: { enabled }, ...(over !== undefined && { expect: { autoDismiss: { enabled: over } } }) }).then((was) => was.autoDismiss!.enabled!), (on) => !on);
  const quiet = useChoice<boolean>('ad-quiet', 'Do not ask me to confirm', (quiet, over) => choicePut.mutateAsync({ autoDismiss: { quiet }, ...(over !== undefined && { expect: { autoDismiss: { quiet: over } } }) }).then((was) => was.autoDismiss!.quiet!), (on) => !on);
  const copies = useChoice<boolean>('dup-on', 'Filter out copies of jobs I have', (enabled, over) => choicePut.mutateAsync({ dupAuto: { enabled }, ...(over !== undefined && { expect: { dupAuto: { enabled: over } } }) }).then((was) => was.dupAuto!.enabled!), (on) => !on);
  // While a save is in flight show the value being saved; otherwise the profile's saved value, so a failed save reverts by itself.
  const shown = { ...saved, ...(choicePut.isPending && choicePut.variables.autoDismiss) };
  const shownDup = { ...dup, ...(choicePut.isPending && choicePut.variables.dupAuto) };
  const held = choicePut.isPending || busy;
  const flip = (c: typeof line, was: boolean) => { sweep.reset(); c.change(!was); };

  const under = (data?.jobs ?? []).filter((j) => !protectedApplying(j) && belowLine(j, saved)); // the SAVED line, never the field; the server skips any job with an open run
  const n = under.length;
  // On any failure refetch the profile: a 409 means the saved line moved, and the count must follow it.
  // How many went back: one answered meanwhile is refused, and the rest still go.
  const back = useApi(async (es: RejectedEntry[]) => (await Promise.allSettled(es.map((e) => api('POST', `jobs/${e.jobId}/move-back`, { eventId: e.eventId, housekeeping: true })))).filter((r) => r.status === 'fulfilled').length, [], { silent: true });
  // The sweep's message. A move to Filtered can be taken back, job by job; one to Finished ("Do not ask me to confirm") cannot: those
  // are not in the rejected list, so there is nothing to build an Undo from. An Undo's result is a new message: this one is closing.
  const filtered = (ids: Set<number>, moved: number, quiet: boolean) => {
    const es = (qc.getQueryData<JobsData>(['jobs'])?.rejected ?? []).filter((e) => ids.has(e.jobId));
    // Some could not go back: that is said, and the rest went.
    const undo = undoOf('', "Couldn't undo that move.", async () => {
      const n = await back.mutateAsync(es);
      if (!n) throw new Error('Nothing went back.');
      if (n < es.length) toast.error(`Couldn't bring back ${plural(es.length - n, 'job')}.`);
      return `Moved ${plural(n, 'job')} back to your Inbox`;
    }, '#auto-dismiss h2');
    toast(`Moved ${plural(moved, 'job')} to ${quiet ? `Finished as ${endedWord('passed')}` : 'Filtered'}`, { id: 'auto-dismiss', ...(moved > 0 && es.length === moved && { undo }) });
  };
  const dismiss = (e: React.MouseEvent<HTMLButtonElement>) => {
    const button = e.currentTarget, ids = new Set(under.map((j) => j.id)), quiet = saved.quiet;
    const s = track('auto-dismiss-sweep', "Couldn't filter the jobs below your line. Nothing was moved.");
    sweep.mutateAsync(saved.below).then(({ moved }) => {
      // The button goes with the jobs: focus stays on the section.
      if (document.activeElement === button || focusLost(null)) document.querySelector<HTMLElement>('#auto-dismiss h2')?.focus();
      filtered(ids, moved, quiet);
    }, () => { void qc.invalidateQueries({ queryKey: ['profile'] }); s.failed(); });
  };
  // Resend only a plain failure at the line still saved; a 409 or a moved line clears the error so the fresh count shows first.
  const retry = (e: React.MouseEvent<HTMLButtonElement>) => (sweep.variables === saved.below && !(sweep.error instanceof ApiError && sweep.error.status === 409) ? dismiss(e) : sweep.reset());
  const callout = 'mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-lg bg-mid-soft px-3.5 py-2.5 text-sm';
  const num = (k: 'below' | 'min') => (e: React.ChangeEvent<HTMLInputElement>) => { sweep.reset(); set(k, e.target.value); };
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={enterSaves(dirty, save)} noValidate>
      <Section title="What counts most" hint={split ? 'The others share what skills leave.' : 'Saved scores change as soon as you save.'}>
        <div ref={keep.ref}>
        {BREAKDOWN_KEYS.map((k) => {
          if (k === 'skills' && share === undefined) {
            return <SkillsLost key={k} retry={reload} />;
          }
          const own = split !== null && k === 'skills';
          const field = own ? 'share' : k;
          return (
            <div key={k} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-1.5 text-sm">
              <Label htmlFor={`weight-${k}`} className="w-32 max-w-full">{SCORE_LABEL[k]}</Label>
              <input id={`weight-${k}`} type="range" min={0} max={own ? 100 : 5} step={own ? 5 : 0.5} value={f[field]} aria-disabled={flow.busy || undefined} aria-valuetext={own ? `${f.share}%` : `${f[k]} of 5`}
                className="h-9 min-w-24 flex-1 accent-primary max-[840px]:h-11 [@media(height<480px)]:h-11" onChange={(e) => { if (!flow.busy) set(field, Number(e.target.value)); }} />
              <output htmlFor={`weight-${k}`} className="w-12 text-right text-muted-foreground tabular-nums">{percent(k)}</output>
            </div>
          );
        })}
        </div>
      </Section>
      <Section id="auto-dismiss" title="Filter out jobs for me">
        {/* An API without the setting has no row. */}
        {p.closedEveryHours !== undefined && <StillOpen saved={p.closedEveryHours} onSignIn={onSignIn} />}
        <SettingRow id="ad-on" label="Filter out low scores" hint="They move to Filtered in your Inbox, with the reason." error={line.error} width="w-auto">
          <Toggle id="ad-on" on={shown.enabled} label="Filter out low scores" describedBy={line.error ? 'ad-on-h ad-on-m' : 'ad-on-h'} disabled={held} onFlip={() => flip(line, shown.enabled)} />
        </SettingRow>
        <SettingRow id="ad-below" label="Lowest score to keep, out of 10" error={badLine ? 'Enter a whole number from 1 to 10.' : undefined} width="w-28">
          <Input id="ad-below" type="number" min={1} max={10} readOnly={flow.busy} disabled={!shown.enabled} className={cn('w-full text-right', CONTROL, BOX)} aria-invalid={badLine || undefined} aria-describedby={badLine ? 'ad-below-m' : undefined} value={f.below} onChange={num('below')} />
        </SettingRow>
        <SettingRow id="ad-quiet" label="Do not ask me to confirm" hint="Jobs filtered out for a low score go straight to Finished instead of waiting under Filtered." error={quiet.error} width="w-auto">
          <Toggle id="ad-quiet" on={shown.quiet} label="Do not ask me to confirm" describedBy={quiet.error ? 'ad-quiet-h ad-quiet-m' : 'ad-quiet-h'} disabled={!shown.enabled || held} onFlip={() => flip(quiet, shown.quiet)} />
        </SettingRow>
        <SettingRow id="dup-on" label="Filter out copies of jobs I have" hint={shownDup.enabled ? copy.copies.settingsNote : copy.copies.settingsOff} error={copies.error} width="w-auto">
          <Toggle id="dup-on" on={shownDup.enabled} label="Filter out copies of jobs I have" describedBy={copies.error ? 'dup-on-h dup-on-m' : 'dup-on-h'} disabled={held} onFlip={() => flip(copies, shownDup.enabled)} />
        </SettingRow>
        <SettingRow id="dup-min" label="How sure the AI must be, in %" hint="Less sure copies wait for your answer." error={badMin ? 'Enter a whole number from 50 to 100.' : undefined} width="w-28">
          <Input id="dup-min" type="number" min={50} max={100} readOnly={flow.busy} disabled={!shownDup.enabled} className={cn('w-full text-right', CONTROL, BOX)} aria-invalid={badMin || undefined} aria-describedby={badMin ? 'dup-min-h dup-min-m' : 'dup-min-h'} value={f.min} onChange={num('min')} />
        </SettingRow>
        <p className="mt-2.5 text-sm text-muted-foreground">
          {!saved.enabled ? 'Off. No job is filtered out for its score.' : n > 0 ? 'Applies to jobs scored from now on, and to re-scores.' : `Applies to jobs scored from now on. No Inbox job scores below ${saved.below} right now.`}
        </p>
        {sweep.isError && !dirty ? (
          <div className={callout}>
            <span role="alert" className="text-destructive">Couldn't filter them out: {errText(sweep.error)}. Nothing was moved.</span>
            <Button type="button" variant="outline" className={CONTROL} onClick={retry}>Try again</Button>
          </div>
        ) : n > 0 ? (
          dirty ? <p className="mt-2 text-sm text-muted-foreground">Save first to filter jobs already in your Inbox.</p> : (
            <div className={callout}>
              <span>{plural(n, 'job')} in your Inbox already score below {saved.below}.</span>
              <Button type="button" variant="outline" className={CONTROL} disabled={held || sweep.isPending} onClick={dismiss}>{sweep.isPending ? 'Filtering…' : `Filter ${n} now`}</Button>
            </div>
          )
        ) : null}
        <Answers answers={p.dupAnswers ?? []} />
      </Section>
      {(dirty || flow.busy) && <SaveBar name="Scoring" busy={flow.busy} error={put.isError && errText(put.error)} onSave={() => void save()} onDiscard={discard} />}
    </form>
  );
}

/** The profile, or what stands in for it while it loads. */
export function useProfilePage(children: (p: ProfileData) => React.ReactNode) {
  const { data: p, isError } = useProfile();
  if (isError && !p) return <div className="py-4 text-sm">Couldn't load your profile.</div>;
  if (!p) return <div className="py-4"><Skeleton className="h-40 w-full" /></div>;
  return <>{children(p)}</>;
}

/** Above this many, a re-score asks first: each job costs a call on the person's AI plan. */
const ASK_ABOVE = 20;

/** Old and missing scores, over the preferences that made them old. */
function StaleScores({ p }: { p: ProfileData }) {
  const rescore = useRescoreStale();
  const dismissAll = useStaleOkAll();
  const qc = useQueryClient();
  const mounted = useMounted();
  // The size of the button that asked: No takes its place and its size, so a second tap there spends nothing.
  const [asking, setAsking] = useState<{ minWidth: number; minHeight: number } | null>(null);
  const turned = useRef(0);
  const ask = useRef<HTMLButtonElement>(null);
  const no = useRef<HTMLButtonElement>(null);
  const n = p.staleCount + p.unscoredCount;
  const swap = (to: typeof asking) => { turned.current = Date.now(); flushSync(() => setAsking(to)); };
  // No, never Yes, takes the focus: a second Enter must not spend anything.
  const open = () => { const r = ask.current?.getBoundingClientRect(); swap({ minWidth: r?.width ?? 0, minHeight: r?.height ?? 0 }); no.current?.focus(); };
  const close = () => { swap(null); ask.current?.focus(); };
  // The pressed button goes with the question or the banner: the page's heading takes the focus, at the press.
  const home = () => document.querySelector<HTMLElement>('[data-focus-home]')?.focus();
  const send = (seen: number) => {
    home();
    rescore.mutateAsync(seen).catch(async (e: Error) => {
      toast.error(e.message);
      if (!(e instanceof ApiError && e.status === 409)) return;
      // More jobs than the person saw: read again, and ask with the right number.
      await qc.invalidateQueries({ queryKey: ['profile'] });
      if (mounted.current) open();
    });
  };
  const yes = () => { swap(null); send(n); };
  const dismiss = () => { dismissAll.mutate(undefined); home(); };
  // Nothing left to ask about: the question is gone for good.
  useLayoutEffect(() => { if (asking && n === 0) { setAsking(null); if (focusLost(null)) home(); } }, [n]);
  return (
    <div role="status">{n > 0 && (
      <div className="my-2 flex flex-wrap items-center gap-2.5 rounded-lg bg-mid-soft px-3.5 py-2.5 text-sm">
        {p.staleCount > 0 && <span>{copy.staleScores(p.staleCount)}</span>}
        {p.unscoredCount > 0 && <span>{copy.unscoredJobs(p.unscoredCount)}</span>}
        {asking ? (
          <>
            <Button ref={no} variant="outline" className={CONTROL} style={asking} aria-describedby="rescore-question" onClick={close}>No</Button>
            <Button variant="outline" className={CONTROL} onClick={(e) => { if (!tooSoon(e, turned.current)) yes(); }}>Yes</Button>
            <span id="rescore-question" className="basis-full font-semibold">{p.staleCount > 0 ? `Score ${plural(n, 'job')} again?` : `Score ${plural(n, 'job')}?`} This uses your AI plan.</span>
          </>
        ) : (
          <>
            <Button ref={ask} variant="outline" className={CONTROL} disabled={rescore.isPending} onClick={() => (n > ASK_ABOVE ? open() : send(n))}>{p.staleCount > 0 ? 'Re-score' : 'Score'} {plural(n, 'job')}</Button>
            {p.staleCount > 0 && <Button variant="outline" className={CONTROL} disabled={dismissAll.isPending} onClick={(e) => { if (!tooSoon(e, turned.current)) dismiss(); }}>{copy.staleOk.all}</Button>}
          </>
        )}
      </div>
    )}</div>
  );
}

export function ProfilePage({ onCareer = () => undefined }: { onCareer?: () => void }) {
  const [bar, setBar] = useState(false); // the preferences' Save bar is up: Save is then the page's filled button
  return useProfilePage((p) => (
    <>
      <StaleScores p={p} />
      <Resume p={p} bar={bar} onCareer={onCareer} />
      <PrefsForm initial={p.preferences} homeCity={p.homeCity} onBar={setBar} />
    </>
  ));
}

export function ScoringPage({ onSignIn = () => undefined }: { onSignIn?: () => void }) {
  const skills = useSkills();
  return useProfilePage((p) => {
    const s = skills.data?.settings;
    // Which of the two the Skills slider is has to be known first. Only before the first answer: a Try again keeps the form.
    if (!s && !skills.errorUpdateCount) return <div className="py-4"><Skeleton className="h-40 w-full" /></div>;
    return <Scoring p={p} share={s && (s.mode === 'on' ? s.share : null)} retry={() => void skills.refetch()} onSignIn={onSignIn} />;
  });
}
