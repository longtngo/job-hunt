import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronLeftIcon, ChevronRight, Pencil, Plus } from 'lucide-react';
import { copy, effectiveSkills, skillKey, type EffectiveSkill, type SkillKind, type SkillsData } from '@jh/shared';
import { listReading, usePutSkills, useReadSkills, useSkills, useStopSkills, useUndoSkills, type SkillsBody } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { asEdit, stillOurs, type Edits } from '@/features/detail/skill-edits';
import { CHANGED, notSaved, saidWithUndo } from '@/features/detail/skills/actions';
import { useDraft, useDrafts, useSave } from '@/lib/drafts';
import { shortDate } from '@/lib/format';
import { toast } from '@/lib/messages';
import { afterGone, watchMoved } from '@/lib/return-focus';
import { cn } from '@/lib/utils';
import { FoundPage, FoundSection } from './FoundSkills';
import { ReportBox } from './ReportSkills';
import { BOX, CONTROL, SELECT, SkillsLost } from './SettingRow';
import { Fold, KINDS, SourceBox, StopButton, useBoxPress, useFolds, usePicked, WRAPS, type Folds } from './skill-parts';

const COUNTS = { now: ['always', 'Full', 'counts in full'], old: ['half', 'Half', 'counts half'], no: ['never', 'Off', 'is off'] } as const;
type State = EffectiveSkill['state'];
const WINDOWS = [1, 2, 3, 4, 5, 6, 7, 8, 10, 15, 20, 30];
const years = (n: number) => (n === 1 ? '1 year' : `${n} years`);
const ADD = 'skills:add';
/** The name a search gave the add form, kept once the form holds a change. */
const ADD_NAME = 'skills:add-name';
const EDIT = 'skills:edit:';
// Which forms were on screen, kept with the typed words but asked about by no reload: those come back open.
const ADD_OPEN = 'skills:adding';
const EDIT_OPEN = 'skills:editing';
const NAME_MAX = 80; // PUT /skills refuses a longer name
const TOO_LONG = `A skill name has at most ${NAME_MAX} letters.`;
const gone = (name: string) => `${name} is no longer on your list.`;

function why(s: EffectiveSkill): string {
  switch (s.why) {
    case 'recent': return `Used ${s.lastYear}`;
    case 'platform': return `Used with ${s.platform}`;
    case 'undated': return s.kind === 'language' ? 'No job on your resume uses it, counts half' : 'On your resume, no year';
    case 'old': return `Last used ${s.lastYear}, counts half`;
    case 'always': return 'You chose full';
    case 'half': return 'You chose half';
    case 'never': return 'You turned it off';
    case 'added': return 'You added it';
  }
}

/** A skill you added keeps its kind only in its edit, so an Undo after a change that names a kind, or removes it, sends the kind too. */
const before = (s: EffectiveSkill, next: Edits[string]): Edits[string] =>
  s.added && s.edit && (next === null || next.kind) ? { ...asEdit(s), kind: s.edit.kind ?? s.edit.listKind } : asEdit(s);

/** The edit that makes a skill count as chosen: none of its own where the list already says so. */
function counting(s: EffectiveSkill, want: State, data: SkillsData): Edits[string] {
  const { counts: _counts, ...rest } = asEdit(s) ?? {};
  const plain = Object.keys(rest).length ? rest : null;
  const edits = Object.fromEntries(data.skills.flatMap((x) => {
    const e = skillKey(x.name) === skillKey(s.name) ? plain && { ...x.edit, ...plain, counts: undefined } : x.edit;
    return e ? [[skillKey(x.name), { ...e, name: x.name }]] : [];
  }));
  const own = effectiveSkills(data.skills.filter((x) => !x.added), edits, { window: data.settings.window, year: new Date().getFullYear() })
    .find((x) => skillKey(x.name) === skillKey(s.name));
  return own?.state === want ? plain : { ...rest, counts: COUNTS[want][0] };
}

/** A part of the row of the skill at `key`. Its name is where focus goes after a press: it acts on nothing. */
const inRow = (key: string, part: string) => [...document.querySelectorAll<HTMLElement>('[data-skill]')].find((x) => x.dataset.skill === key)?.querySelector<HTMLElement>(part) ?? null;
const rowName = (key: string) => inRow(key, '[data-name]');
const rowPencil = (key: string) => inRow(key, '[data-pencil]');
const heading = () => document.querySelector<HTMLElement>('#my-skills h2');

/** `kind`: the skill's, for an Undo of one that has left the list meanwhile. */
type Plan = { body: SkillsBody; back: SkillsBody; said: string; kind?: SkillKind };

/** The server stores an edit of a skill the list does not have only with a kind. */
const storable = (back: SkillsBody, skills: EffectiveSkill[], kind?: SkillKind): SkillsBody => back.edits ? {
  ...back,
  edits: Object.fromEntries(Object.entries(back.edits).map(([name, edit]) => [
    name, edit && !skills.some((s) => skillKey(s.name) === skillKey(name)) ? { ...edit, kind: edit.kind ?? kind } : edit,
  ])),
} : back;

/** Saves what `make` works out from the list as it is when its turn comes, so each Undo restores the state before its own.
 * Resolves to false when it failed. `retry`: false where a form keeps what was typed. */
function useSaveSkills() {
  const qc = useQueryClient();
  const put = usePutSkills();
  const save = (id: string, make: (data: SkillsData) => Plan | null, home: () => HTMLElement | null, { retry = true, what = 'that skill' } = {}): Promise<boolean> => {
    let plan: Plan | null = null;
    return put.mutateAsync(async (skills) => {
      plan = make({ ...qc.getQueryData<SkillsData>(['skills'])!, skills });
      return plan && plan.body;
    }).then(
      (saved) => {
        if (plan && saved) {
          const { said, back, kind } = plan;
          // A row the Undo brings back is waited for; where it takes one away, the title stands in.
          const returns = Object.values(back.edits ?? {}).some(Boolean);
          const takeBack = () => put.mutateAsync(async (skills) => {
            // The years, like a skill: changed since (by the list just read), nothing is undone.
            if (back.window !== undefined && qc.getQueryData<SkillsData>(['skills'])!.settings.window !== saved.settings.window) return null;
            const ours = stillOurs(back, saved.skills, skills);
            return ours && storable(ours, skills, kind);
          }).then((sent) => (sent ? undefined : CHANGED));
          saidWithUndo(said, id, takeBack, returns ? home : () => home() ?? heading());
        }
        return true;
      },
      (err: Error) => { notSaved(id, err, retry ? () => void save(id, make, home, { retry, what }) : undefined, what); return false; },
    );
  };
  return save;
}
type Save = ReturnType<typeof useSaveSkills>;

const Field = ({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) => (
  <label className={cn('grid min-w-0 gap-0.5 text-xs text-muted-foreground', className)}>{label}{children}</label>
);
const KindSelect = ({ value, busy, onChange }: { value: SkillKind; busy: boolean; onChange: (k: SkillKind) => void }) => (
  <select className={cn(SELECT, 'text-foreground')} value={value} aria-disabled={busy || undefined} onChange={(e) => { if (!busy) onChange(e.target.value as SkillKind); }}>
    {KINDS.map(([k, , one]) => <option key={k} value={k}>{one}</option>)}
  </select>
);
const FORM = 'flex flex-wrap items-end gap-x-3 gap-y-2 border-b pt-2 pb-3 last:border-b-0';
const escapes = (cancel: () => void) => (e: React.KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } };

/** Once `form` has gone, focus goes to `to`, or the page's title, unless the person moved meanwhile (`moved`: taken at the press). */
function focusOnceGone(form: HTMLElement, to: () => HTMLElement | null, moved: () => boolean) {
  afterGone(() => !form.isConnected, () => (to() ?? heading())?.focus(), moved);
}

/** At most what a name may hold, and no half of a character. */
const cut = (name: string) => name.slice(0, NAME_MAX).replace(/[\uD800-\uDBFF]$/, '').trim();

function AddForm({ prefill, skills, save, onAdded, onClose }: { prefill: string; skills: EffectiveSkill[]; save: Save; onAdded: (kind: SkillKind) => void; onClose: () => void }) {
  const drafts = useDrafts<unknown>();
  const given = cut(prefill || ((drafts.get(ADD_NAME) as string | undefined) ?? ''));
  // Only a typed name is asked about before a reload: the kind is a pick from a list.
  const { value: f, set, clear, left } = useDraft(ADD, { name: given, kind: 'language' as SkillKind }, (mine) => 'name' in mine);
  const flow = useSave(ADD, onClose);
  const [error, setError] = useState(prefill.length > NAME_MAX ? TOO_LONG : '');
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // Escape shuts the form and keeps the words; only Cancel drops them.
  const shut = () => { if (flow.busy) return; onClose(); document.querySelector<HTMLElement>('[data-add-skill]')?.focus(); };
  const cancel = () => { flow.drop(); drafts.delete(ADD_NAME); onClose(); document.querySelector<HTMLElement>('[data-add-skill]')?.focus(); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const name = f.name.trim();
    const key = skillKey(name);
    const taken = `${name} is already on your list.`;
    const wrong = !name ? 'Enter the name of a skill.' : skills.some((s) => skillKey(s.name) === key) ? taken : '';
    setError(wrong);
    if (wrong) { field.current?.focus(); return; }
    const make = (data: SkillsData): Plan | null => {
      // Added meanwhile (a slow list): its edit is not written over.
      if (data.skills.some((s) => skillKey(s.name) === key)) { toast.error(taken, { id: `skill-${name}` }); return null; }
      return { body: { edits: { [name]: { kind: f.kind, counts: 'always' } } }, back: { edits: { [name]: null } }, said: `Saved: ${name} counts` };
    };
    const moved = watchMoved();
    const el = form.current!; // taken at the press: the save's own re-read can take the form away before it is done
    flow.save(
      () => save(`skill-${name}`, make, () => rowName(key), { retry: false }).then((ok) => { if (!ok) throw new Error(); }),
      () => { clear(); drafts.delete(ADD_NAME); onAdded(f.kind); onClose(); focusOnceGone(el, () => rowName(key), moved); },
    );
  };
  return (
    <form ref={form} className={FORM} aria-label="Add new skill" onSubmit={submit} onKeyDown={escapes(shut)}>
      <Field label="Skill" className="flex-1 basis-45">
        <Input ref={field} className={cn(CONTROL, BOX, 'bg-card text-foreground')} autoFocus={!left} maxLength={NAME_MAX} readOnly={flow.busy} value={f.name} aria-invalid={!!error || undefined} onChange={(e) => { setError(''); set('name', e.target.value); }} />
      </Field>
      <Field label="Kind"><KindSelect value={f.kind} busy={flow.busy} onChange={(k) => { drafts.set(ADD_NAME, given); set('kind', k); }} /></Field>
      <Button type="button" variant="outline" className={CONTROL} onClick={cancel}>Cancel</Button>
      <Button type="submit" variant="outline" className={CONTROL} aria-disabled={flow.busy || undefined}>Add</Button>
      {error && <p role="alert" className="basis-full text-sm text-destructive">{error}</p>}
    </form>
  );
}

/** `dropped`: a new list dropped the skill; the form stays, with what was typed, and says so. */
function EditForm({ s, dropped, save, onSaved, onClose }: { s: EffectiveSkill; dropped: boolean; save: Save; onSaved: (kind: SkillKind) => void; onClose: () => void }) {
  const key = skillKey(s.name);
  const { value: f, set, clear, left } = useDraft(EDIT + key, { year: String(s.lastYear ?? ''), kind: s.kind });
  const flow = useSave(EDIT + key, onClose);
  const [error, setError] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const id = `skill-${s.name}`;
  // The row of a dropped skill goes with its form, so the title takes focus.
  const back = () => (dropped ? heading() : rowPencil(key))?.focus();
  const shut = () => { if (flow.busy) return; back(); onClose(); };
  const cancel = () => { flow.drop(); back(); onClose(); };
  const close = (el: HTMLElement, moved: () => boolean) => { clear(); onClose(); focusOnceGone(el, () => rowName(key), moved); };
  // `el`: taken at the press, since the save's own re-read can take the form away (a new kind moves the row) before it is done.
  const done = (kind: SkillKind, el: HTMLElement, moved: () => boolean) => () => { onSaved(kind); close(el, moved); };
  const send = (change: (now: EffectiveSkill) => { next: Edits[string]; said: string }, kind: SkillKind) => {
    let missing = false;
    flow.save(
      () => save(id, (data) => {
        const now = data.skills.find((x) => skillKey(x.name) === key);
        if (!now) { missing = true; toast.error(gone(s.name), { id }); return null; }
        const { next, said } = change(now);
        return { body: { edits: { [now.name]: next } }, back: { edits: { [now.name]: before(now, next) } }, said, kind: now.kind };
      }, () => rowName(key), { retry: false }).then((ok) => { if (!ok || missing) throw new Error(); }),
      done(kind, form.current!, watchMoved()),
    );
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (dropped) return;
    const typed = f.year.trim();
    const last = new Date().getFullYear();
    if (typed && !(/^\d{4}$/.test(typed) && Number(typed) >= 1970 && Number(typed) <= last)) {
      setError(`Enter a year from 1970 to ${last}.`);
      field.current?.focus();
      return;
    }
    const change = { ...(typed && Number(typed) !== s.lastYear && { lastYear: Number(typed) }), ...(f.kind !== s.kind && { kind: f.kind }) };
    if (!Object.keys(change).length) { close(form.current!, watchMoved()); return; }
    send((now) => ({ next: { ...asEdit(now), ...change }, said: `Saved: ${now.name}` }), f.kind);
  };
  return (
    <form ref={form} className={FORM} aria-label={`Edit ${s.name}`} onSubmit={submit} onKeyDown={escapes(shut)}>
      <Field label="Last used, year">
        <Input ref={field} className={cn(CONTROL, BOX, 'w-32 bg-card text-foreground')} autoFocus={!left} inputMode="numeric" placeholder="2024" readOnly={flow.busy} value={f.year} aria-invalid={!!error || undefined} onChange={(e) => { setError(''); set('year', e.target.value); }} />
      </Field>
      <Field label="Kind"><KindSelect value={f.kind} busy={flow.busy} onChange={(k) => set('kind', k)} /></Field>
      <Button type="button" variant="outline" className={CONTROL} onClick={cancel}>Cancel</Button>
      <Button type="submit" variant="outline" className={CONTROL} aria-disabled={flow.busy || undefined}>Save</Button>
      {s.edit && (
        <Button type="button" variant="link" className={cn(CONTROL, 'px-0 underline')} aria-disabled={flow.busy || undefined} onClick={() => {
          send((now) => ({ next: null, said: now.added ? `${now.name} removed from My skills.` : `Saved: ${now.name} is as on your resume` }), s.kind);
        }}>{s.added ? 'Remove' : 'Undo my changes'}</Button>
      )}
      {(dropped || error) && <p role="alert" className="basis-full text-sm text-destructive">{dropped ? gone(s.name) : error}</p>}
    </form>
  );
}

type Rows = {
  save: Save;
  picked: ReadonlyMap<string, State>;
  pick: (key: string, value: State, out: Promise<unknown>) => void;
  editing: string | null;
  /** The open form's skill, where the list no longer has it. */
  dropped: string | null;
  edit: (key: string | null) => void;
  saved: (kind: SkillKind) => void;
};

function Row({ s, rows }: { s: EffectiveSkill; rows: Rows }) {
  const key = skillKey(s.name);
  const editing = rows.editing === key;
  const choose = (want: State) => rows.pick(key, want, rows.save(`skill-${s.name}`, (data) => {
    const now = data.skills.find((x) => skillKey(x.name) === key);
    if (!now) {
      toast.error(gone(s.name), { id: `skill-${s.name}` });
      const row = inRow(key, '[data-name]')?.parentElement;
      if (row) focusOnceGone(row, heading, watchMoved()); // the row goes with the list's answer
      return null;
    }
    const next = counting(now, want, data);
    return { body: { edits: { [now.name]: next } }, back: { edits: { [now.name]: before(now, next) } }, said: `Saved: ${now.name} ${COUNTS[want][2]}`, kind: now.kind };
  }, () => rowName(key)));
  return (
    <>
      <div data-skill={key} className="flex min-h-13 flex-wrap items-center gap-x-2 border-b py-1.5 last:border-b-0">
        <span data-name tabIndex={-1} className="min-w-0 flex-1 basis-32 text-sm wrap-anywhere">
          {s.name}
          {s.edit && <span className="ml-1.5 rounded-full bg-accent px-2 py-px text-xs font-semibold whitespace-nowrap text-primary">yours</span>}
          <span className="block text-muted-foreground">{why(s)}</span>
        </span>
        <div className="ml-auto flex items-center gap-x-2">
        <Button type="button" variant="ghost" data-pencil className="size-9 shrink-0 compact:size-11" aria-label={`Edit ${s.name}`} title={`Edit ${s.name}`} aria-expanded={editing} onClick={() => rows.edit(editing ? null : key)}>
          <Pencil aria-hidden />
        </Button>
        <select className={cn(SELECT, 'w-21 shrink-0')} aria-label={`How ${s.name} counts`} value={rows.picked.get(key) ?? s.state} onChange={(e) => choose(e.target.value as State)}>
          {Object.entries(COUNTS).map(([state, [, word]]) => <option key={state} value={state}>{word}</option>)}
        </select>
        </div>
      </div>
      {editing && <EditForm s={s} dropped={rows.dropped === key} save={rows.save} onSaved={rows.saved} onClose={() => rows.edit(null)} />}
    </>
  );
}

const AddButton = ({ open, onClick }: { open: boolean; onClick: () => void }) => (
  <Button type="button" variant="outline" data-add-skill className={cn(CONTROL, WRAPS)} aria-expanded={open} onClick={onClick}><Plus aria-hidden />Add new skill</Button>
);

const Title = ({ children, add }: { children: string; add?: React.ReactNode }) => (
  <div id="my-skills" data-mark className="flex flex-wrap items-center justify-between gap-2 rounded-lg">
    <h2 tabIndex={-1} data-focus-home className="py-2 text-xl font-semibold outline-none">{children}</h2>
    {add}
  </div>
);

/** At most 12 of the names a read added or took away. */
const some = (names: string[]) => (names.length > 12 ? `${names.slice(0, 12).join(', ')}, and ${names.length - 12} more` : names.join(', '));

/** What the last read changed, under the day it was made. */
function Change({ change, madeAt }: { change: NonNullable<SkillsData['list']['change']>; madeAt: string | null }) {
  const { added, gone, other } = change;
  const counts = [added.length && `${added.length} new`, gone.length && `${gone.length} gone`].filter(Boolean).join(', ');
  const head = [madeAt && `Read ${shortDate(madeAt)}`, counts].filter(Boolean).join(': ');
  const names = ([sign, word, color, list]: readonly [string, string, string, string[]]) => list.length > 0 && (
    <p key={sign}><b aria-hidden className={color}>{sign} </b><span className="sr-only">{word}: </span>{some(list)}</p>
  );
  return (
    <div className="text-muted-foreground">
      <p>{head && `${head}. `}Your own changes stay.</p>
      {([['+', 'New', 'text-hi', added], ['−', 'Gone', 'text-lo', gone]] as const).map(names)}
      {other > 0 && <p>{other} with another year or kind.</p>}
    </div>
  );
}

/** Where the list comes from: reading it again, stopping that, and taking the last read back. */
function Sources({ data }: { data: SkillsData }) {
  const read = useReadSkills();
  const stop = useStopSkills();
  const undo = useUndoSkills();
  const box = useRef<HTMLDivElement>(null);
  const press = useBoxPress(box);
  const { list } = data;
  const { resume, linkedin } = list.sources;
  const from = resume && linkedin ? 'your resume and LinkedIn profile' : resume ? 'your resume' : 'your LinkedIn profile';
  // A read that waits on a pause or a hold is not under way: it says what the job's Skills tab says.
  const pause = data.paused && listReading(data) ? (list.error ?? copy.waiting.claudePaused) : null;
  const reading = !data.paused && listReading(data);
  const failed = list.state === 'failed';
  const off = data.settings.mode !== 'on';
  const changed = list.changed.includes('resume') ? 'Your resume' : list.changed.length ? 'Your LinkedIn profile' : null;
  const change = changed ? null : list.change; // a newer text is what to act on
  const button = (label: string, action: typeof read, said?: (d: SkillsData) => string, leads = true) => {
    const Press = action === stop ? StopButton : Button;
    return (
      <Press key={label} type="button" variant="outline" data-next={leads || undefined} className={cn(CONTROL, WRAPS)} onClick={(e) => press({
        mutate: (v, o) => action.mutate(v, { ...o, onSuccess: (d) => { if (said) toast(said(d), { id: 'skills-source' }); } }),
      }, e.detail)}>{label}</Press>
    );
  };
  return (
    <SourceBox ref={box} busy={reading} words={<>
        <p className={cn(failed && !reading && 'font-semibold text-mid')}>{reading ? `Reading ${from}` : `Skills from ${from}${failed ? ' could not be read' : ''}`}</p>
        {reading ? <p role="status" className="text-muted-foreground">About a minute. You can leave this page.</p>
          : failed ? <p className="text-muted-foreground">Your own changes are safe.{!off && ' Try again.'}</p>
          : pause ? <p role="status" className="text-mid">{pause}</p>
          : list.error ? <p className="text-mid">{list.error}</p>
          : list.held === 'undone' ? <p className="text-muted-foreground">{list.madeAt && `Read ${shortDate(list.madeAt)}. `}You undid the newer read.</p>
          : changed ? <p className="text-mid">{changed} changed since. These are the old skills.</p>
          : change ? <Change change={change} madeAt={list.madeAt} />
          : <p className="text-muted-foreground">{list.madeAt && `Read ${shortDate(list.madeAt)}. `}Your own changes stay.</p>}
      </>}>
      {list.canStop && listReading(data) && button('Stop', stop, () => 'Stopped. Your skills are as before.')}
      {!reading && !pause && !off && (
        <div className="flex flex-wrap gap-2">
          {change && !failed && button('Undo', undo, (d) => `Your skills are as they were ${d.list.madeAt ? `on ${shortDate(d.list.madeAt)}` : 'before'}.`, false)}
          {button(failed ? 'Try again' : 'Read again', read)}
        </div>
      )}
    </SourceBox>
  );
}

const Plain = ({ children }: { children: React.ReactNode }) => (
  <section className="py-3">
    <h2 className="text-base font-semibold">Languages</h2>
    <div className="mt-1 text-sm">{children}</div>
  </section>
);

type Page = { data: SkillsData; skills: EffectiveSkill[]; rows: Rows; folds: Folds; adding: React.ReactNode };

/** The short page. A row stays in the section it was first shown in until the page is left, or the list or the years change. */
function Short({ data, skills, rows, folds, adding, onAll, onAllFound }: Page & { onAll: () => void; onAllFound: () => void }) {
  const save = rows.save;
  const [pickedYears, pickYears] = usePicked<number>();
  const was = useRef({ at: '', map: new Map<string, { state: State; kind: SkillKind }>() });
  const at = `${data.list.madeAt} ${data.settings.window}`;
  if (was.current.at !== at) was.current = { at, map: new Map() };
  const first = (s: EffectiveSkill) => {
    const key = skillKey(s.name);
    return was.current.map.get(key) ?? was.current.map.set(key, { state: s.state, kind: s.kind }).get(key)!;
  };
  const mine = skills.filter((s) => s.added);
  const listed = skills.filter((s) => !s.added).map((s) => ({ s, ...first(s) }));
  const on = listed.filter((x) => x.state === 'now' && x.kind === 'language');
  const off = listed.filter((x) => x.state !== 'now');
  const chosen = pickedYears.get('years') ?? data.settings.window;
  const list = (all: EffectiveSkill[]) => all.map((s) => <Row key={skillKey(s.name)} s={s} rows={rows} />);
  const setWindow = (n: number) => pickYears('years', n, save('set-skill-years', (d) => ({ body: { window: n }, back: { window: d.settings.window }, said: `Saved: ${years(n)}` }),
    () => document.getElementById('skill-years'), { what: 'Years a skill stays current' }));
  const reading = listReading(data);
  return (
    <>
      {adding}
      <Sources data={data} />
      <ReportBox />
      <FoundSection folds={folds} onAll={onAllFound} />
      {!skills.length && (reading || data.list.state === 'failed') ? (
        <Plain>{reading && !data.paused ? <div aria-hidden>{[100, 80, 55].map((w) => <Skeleton key={w} className="my-3 h-3.5" style={{ width: `${w}%` }} />)}</div> : <p className="text-muted-foreground">None yet.</p>}</Plain>
      ) : (
        <>
          {mine.length > 0 && <Fold id="mine" title="You added" extra={mine.length} folds={folds}>{list(mine)}</Fold>}
          <Fold id="on" title="Languages that count" extra={on.length} folds={folds}>
            <p className="text-sm text-muted-foreground">Missing a job&apos;s main language holds skills at 4.</p>
            {list(on.map((x) => x.s))}
          </Fold>
          {off.length > 0 && <Fold id="off" title="Half or off" extra={off.length} folds={folds}>{list(off.map((x) => x.s))}</Fold>}
          <Fold id="years" title="Older skills" folds={folds}>
            <div className="flex min-h-13 flex-wrap items-center gap-2 py-1.5 text-sm">
              <label htmlFor="skill-years" className="min-w-0 flex-1 basis-32 wrap-anywhere">Years a skill stays current<span className="block text-muted-foreground">Older skills count half.</span></label>
              <select id="skill-years" className={cn(SELECT, 'ml-auto shrink-0')} value={chosen} onChange={(e) => setWindow(Number(e.target.value))}>
                {[...new Set([...WINDOWS, chosen])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{years(n)}</option>)}
              </select>
            </div>
          </Fold>
          <button type="button" data-all className="mt-3 flex min-h-13 w-full items-center gap-2 rounded-lg text-left text-sm font-semibold hover:bg-muted" onClick={onAll}>
            <span className="flex-1">See all {skills.length} {skills.length === 1 ? 'skill' : 'skills'}</span><ChevronRight aria-hidden className="size-4 shrink-0" />
          </button>
        </>
      )}
    </>
  );
}

function All({ skills, rows, folds, adding, add, q, onQuery, onAdd }: Page & { add: React.ReactNode; q: string; onQuery: (q: string) => void; onAdd: (name: string) => void }) {
  const find = q.trim().toLowerCase();
  const hit = skills.filter((s) => s.name.toLowerCase().includes(find));
  const count = (all: EffectiveSkill[], state: State) => all.filter((s) => s.state === state).length;
  return (
    <>
      <p className="text-sm text-muted-foreground">{count(skills, 'now')} count, {count(skills, 'old')} count half, {count(skills, 'no')} off.</p>
      <div className="flex flex-wrap gap-2 py-3">
        <Input type="search" className={cn(CONTROL, BOX, 'w-auto flex-1 basis-45 bg-card')} aria-label="Find a skill" placeholder="Find a skill" value={q} onChange={(e) => onQuery(e.target.value)} />
        {add}
      </div>
      {adding}
      {hit.length ? KINDS.map(([kind, title]) => {
        const of = hit.filter((s) => s.kind === kind).sort((a, b) => (b.lastYear ?? 0) - (a.lastYear ?? 0) || a.name.localeCompare(b.name));
        const half = count(of, 'old'), off = count(of, 'no');
        return of.length > 0 && (
          <Fold key={kind} id={find ? `q-${kind}` : `kind-${kind}`} title={title} def={!!find || kind === 'language'} folds={folds}
            extra={`${of.length}${half ? `, ${half} half` : ''}${off ? `, ${off} off` : ''}`}>
            {of.map((s) => <Row key={skillKey(s.name)} s={s} rows={rows} />)}
          </Fold>
        );
      }) : find && (
        <div className="py-6 text-center text-sm">
          <p className="wrap-anywhere">No skill called &quot;{q.trim()}&quot;.</p>
          <Button type="button" variant="outline" className="mt-3 h-auto min-h-9 max-w-full shrink py-1.5 whitespace-normal wrap-anywhere compact:min-h-11" onClick={() => onAdd(q.trim())}><Plus aria-hidden />Add {q.trim()}</Button>
        </div>
      )}
    </>
  );
}

export function MySkills({ onResume }: { onResume: () => void }) {
  const { data, errorUpdateCount, isFetching, refetch } = useSkills();
  const save = useSaveSkills();
  const drafts = useDrafts<unknown>();
  const folds = useFolds();
  const [picked, pick] = usePicked<State>();
  // A form that was on screen when the page was left comes back open.
  const [adding, showAdding] = useState<string | null>(() => (drafts.has(ADD_OPEN) ? '' : null));
  const [editing, showEditing] = useState(() => (drafts.get(EDIT_OPEN) as string | undefined) ?? null);
  const setAdding = (name: string | null) => { if (name === null) drafts.delete(ADD_OPEN); else drafts.set(ADD_OPEN, true); showAdding(name); };
  const setEditing = (key: string | null) => { if (key === null) drafts.delete(EDIT_OPEN); else drafts.set(EDIT_OPEN, key); showEditing(key); };
  const [view, setView] = useState<'short' | 'all' | 'found'>('short');
  const [q, setQ] = useState('');
  // The open form's skill as last listed, and where, for when a new list drops it.
  const seen = useRef<{ s: EffectiveSkill; at: number }>(undefined);
  const listed = (key: string | null) => !!data?.skills.some((s) => skillKey(s.name) === key);
  const restore = useRef(editing);
  useEffect(() => {
    if (!data || isFetching) return;
    // Words for a skill the list no longer has could be neither saved nor cancelled: they go, unless their form is on screen.
    for (const k of [...drafts.keys()]) {
      const key = k.startsWith(EDIT) ? k.slice(EDIT.length) : null;
      if (key !== null && !listed(key) && !(seen.current && key === editing)) drafts.delete(k);
    }
    const back = restore.current;
    restore.current = null;
    if (back === null) return;
    const s = data.skills.find((x) => skillKey(x.name) === back);
    if (!s) return;
    // The form that comes back is put on screen: its section unfolded, or All skills where the short page has no row for it.
    const section = s.added ? 'mine' : s.state !== 'now' ? 'off' : s.kind === 'language' ? 'on' : null;
    if (section) folds.set(section, true);
    else { setView('all'); folds.set(`kind-${s.kind}`, true); }
  }, [data, isFetching]);

  const sourced = !!data && (data.list.sources.resume || data.list.sources.linkedin);
  // The heading keeps its place in the tree through loading and both views: a link that focused it must not lose it.
  const frame = (body: React.ReactNode, add?: React.ReactNode) => (
    <>
      {view !== 'short' && <Button type="button" variant="ghost" className={cn(CONTROL, '-ml-2.5')} onClick={() => show('short')}><ChevronLeftIcon aria-hidden />My skills</Button>}
      <Title add={add}>{view === 'short' ? 'My skills' : view === 'all' ? 'All skills' : 'Found in your context folders'}</Title>
      {body}
    </>
  );
  // Once it has failed, the words stay through the Try again, so its button does not go from under the press.
  if (!data) return frame(errorUpdateCount ? <SkillsLost retry={() => void refetch()} /> : <div className="py-4"><Skeleton className="h-40 w-full" /></div>);
  if (!sourced) {
    return frame(
      <Plain>
        <p className="py-3">Your skills come from your resume.</p>
        <Button type="button" variant="outline" className={CONTROL} onClick={onResume}>Add your resume</Button>
      </Plain>,
    );
  }
  // One row a name: entries of one name carry one edit.
  const skills = [...new Map(data.skills.map((s) => [skillKey(s.name), s])).values()];
  const at = skills.findIndex((s) => skillKey(s.name) === editing);
  // Not from a cached list on the way back, which may still have a skill the new one dropped.
  if (at >= 0 && (restore.current === null || !isFetching)) seen.current = { s: skills[at], at };
  const dropped = at < 0 && seen.current && skillKey(seen.current.s.name) === editing ? editing : null;
  if (dropped !== null) skills.splice(seen.current!.at, 0, seen.current!.s);
  /** Closing the form of a dropped skill drops its words: nothing could reach them again. */
  const leaveForm = () => { if (dropped !== null) drafts.delete(EDIT + dropped); };
  const open = (kind: SkillKind) => folds.set(`kind-${kind}`, true);
  const rows: Rows = {
    save, picked, pick, editing, dropped, saved: open,
    edit: (key) => { leaveForm(); setEditing(key); },
  };
  const toggleAdd = () => setAdding(adding === null ? '' : null);
  // The other view starts with nothing open, and its title takes focus.
  function show(next: typeof view) {
    flushSync(() => {
      leaveForm();
      setEditing(null);
      setAdding(null);
      setQ('');
      setView(next);
    });
    heading()?.focus();
  }
  const add = <AddButton open={adding !== null} onClick={toggleAdd} />;
  const page: Page = {
    data, skills, rows, folds,
    adding: adding !== null && (
      <AddForm key={adding} prefill={adding} skills={skills} save={save} onClose={() => setAdding(null)} onAdded={(kind) => { open(kind); folds.set('mine', true); setQ(''); }} />
    ),
  };
  const search = (next: string) => { folds.forget(); setQ(next); };
  if (view === 'found') return frame(<FoundPage mine={skills} folds={folds} q={q} onQuery={search} />);
  return view === 'all'
    ? frame(<All {...page} add={add} q={q} onQuery={search} onAdd={(name) => { drafts.delete(ADD); drafts.delete(ADD_NAME); setAdding(name); }} />)
    : frame(<Short {...page} onAll={() => show('all')} onAllFound={() => show('found')} />, add);
}
