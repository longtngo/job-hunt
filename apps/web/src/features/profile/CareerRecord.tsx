import { useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Pencil, Plus } from 'lucide-react';
import { normDates, type Cert, type CareerView, type CareerEdit, type CareerPatch, type JobView, type LineView } from '@jh/shared';
import { useCareerEdit, type CareerDone } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useDraft, useDrafts, useSave } from '@/lib/drafts';
import { plural } from '@/lib/format';
import { toast } from '@/lib/messages';
import { afterGone, focusAfterUndo, watchMoved } from '@/lib/return-focus';
import { cn } from '@/lib/utils';
import { BOX, CONTROL } from './SettingRow';
import { Fold, type Folds } from './skill-parts';

export const DATES = 'Write dates like "May 2026 - Nov 2026" or "May 2026 - Present", start first.';
const LINK = cn(CONTROL, 'px-0 underline');

const at = (f: string) => document.querySelector<HTMLElement>(`[data-f="${f}"]`);
/** Once what was pressed has gone, focus goes to `f`, unless the person moved meanwhile (`moved`: taken at the press). */
export const focusLater = (f: string, gone: Element | null, moved = watchMoved()) =>
  afterGone(() => !gone?.isConnected && !!at(f), () => at(f)!.focus(), moved, () => true);

/** Sends an edit and resolves to the answer, or null when it was refused: then it is said, and the record is read again. */
export function useCareerSend() {
  const edit = useCareerEdit();
  return {
    /** An edit is on its way. They go one at a time, so the last one sent is out until all are in. */
    busy: edit.isPending,
    send: (body: CareerEdit): Promise<CareerDone | null> => edit.mutateAsync(body).catch((e: Error) => {
      toast.error(e.message, { id: 'career-edit' });
      return null;
    }),
    /** Says what was done, with an Undo that takes back only this; `home`: where focus goes then. */
    undoable: (said: string, id: string, undo: CareerPatch[], home: () => HTMLElement | null) => {
      toast(said, {
        id,
        undo: {
          said: 'Changed back', failed: "Couldn't change it back.",
          run: () => {
            const out = edit.mutateAsync({ op: 'undo', patches: undo }).then((r) => (r.undone === 0 ? 'Changed since. Nothing was undone.' : undefined));
            focusAfterUndo(home, out);
            return out;
          },
        },
      });
    },
  };
}
export type Send = ReturnType<typeof useCareerSend>;

/** Whether the form of `key` is open: kept with its words, so it comes back as it was. */
export function useOpen(key: string) {
  const drafts = useDrafts<unknown>();
  const [open, set] = useState(() => drafts.has(`${key}:open`));
  return [open, (v: boolean) => { if (v) drafts.set(`${key}:open`, true); else drafts.delete(`${key}:open`); set(v); }] as const;
}

type FieldSpec = { key: string; label: string; area?: boolean; numeric?: boolean };
/** `check`: the field that is wrong and why. `send`: null where nothing changed; the answer is null where it was refused. */
export function CareerForm({ draft, label, fields, saved, check, send, onClose, save = 'Save', remove, home }: {
  draft: string; label: string; fields: FieldSpec[]; saved: Record<string, string>;
  check?: (v: Record<string, string>, changed: string[]) => [string, string] | undefined;
  send: (v: Record<string, string>, changed: string[]) => Promise<unknown> | null;
  onClose: () => void; save?: string; remove?: () => Promise<unknown>; home: string;
}) {
  const { value, set, clear, left } = useDraft<Record<string, string>>(draft, saved);
  const drafts = useDrafts<object>();
  const flow = useSave(draft, onClose);
  const [wrong, setWrong] = useState<[string, string]>();
  const form = useRef<HTMLFormElement>(null);
  const shut = () => { clear(); onClose(); };
  const cancel = () => { if (flow.busy) return; const moved = watchMoved(); const el = form.current; flow.drop(); shut(); focusLater(home, el, moved); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (flow.busy) return;
    const changed = Object.keys(drafts.get(draft) ?? {});
    const bad = check?.(value, changed);
    setWrong(bad);
    if (bad) { form.current?.querySelector<HTMLElement>(`[name="${bad[0]}"]`)?.focus(); return; }
    const el = form.current;
    const moved = watchMoved();
    const out = send(value, changed);
    if (!out) { shut(); focusLater(home, el, moved); return; }
    flow.save(() => out.then((r) => { if (!r) throw new Error(); }), () => { shut(); focusLater(home, el, moved); });
  };
  return (
    <form ref={form} aria-label={label} noValidate onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } }} className="my-2 grid gap-2 rounded-lg border p-3 text-sm">
      {fields.map((f, i) => {
        const props = {
          name: f.key, value: value[f.key], readOnly: flow.busy, autoFocus: i === 0 && !left, inputMode: f.numeric ? 'numeric' as const : undefined,
          'aria-invalid': wrong?.[0] === f.key || undefined, className: cn(BOX, 'bg-card', !f.area && CONTROL),
          onChange: (e: { target: { value: string } }) => { setWrong(undefined); set(f.key, e.target.value); },
        };
        return <label key={f.key} className="grid gap-1 font-medium">{f.label}{f.area ? <Textarea rows={3} {...props} /> : <Input {...props} />}</label>;
      })}
      {wrong && <p role="alert" className="text-destructive">{wrong[1]}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className={CONTROL} aria-disabled={flow.busy || undefined}>{save}</Button>
        <Button type="button" variant="outline" className={CONTROL} onClick={cancel}>Cancel</Button>
        {remove && <Button type="button" variant="outline" className={CONTROL} aria-disabled={flow.busy || undefined} onClick={() => flow.save(() => remove().then((r) => { if (!r) throw new Error(); }), shut)}>Remove</Button>}
      </div>
    </form>
  );
}

const CHIP = 'ml-1.5 rounded-full px-2 py-px text-xs font-semibold whitespace-nowrap';
const chip = (x: { source: string; onResume?: string }) => {
  if (x.source === 'linkedin') return <span className={cn(CHIP, 'bg-muted')}>LinkedIn</span>;
  if (x.source === 'you') return <span className={cn(CHIP, 'bg-muted')}>yours</span>;
  if (x.onResume === 'new') return <span className={cn(CHIP, 'bg-new-soft text-new')}>New</span>;
  if (x.onResume === 'gone') return <span className={cn(CHIP, 'bg-muted')}>Not on the new resume</span>;
  return null;
};

const offChip = (x: LineView) => x.off && <span className={cn(CHIP, 'bg-muted')}>Not on your general resume</span>;

function Line({ line, jobId, api }: { line: LineView; jobId: string; api: Send }) {
  const key = `career:line:${line.id}`;
  const [open, setOpen] = useOpen(key);
  const remove = async () => {
    const moved = watchMoved();
    const row = at(`line-${line.id}`) ?? document.activeElement;
    const r = await api.send({ op: 'remove', id: line.id });
    if (!r) return r;
    focusLater(`add-${jobId}`, row, moved);
    api.undoable('Line removed', `career-line-${line.id}`, r.undo, () => at(`line-${line.id}`));
    return r;
  };
  return (
    <li data-row>
      {open ? (
        <CareerForm draft={key} label="Change the line" home={`line-${line.id}`} onClose={() => setOpen(false)} saved={{ v: line.text }} fields={[{ key: 'v', label: 'Line', area: true }]} remove={remove}
          send={(v, changed) => {
            if (!changed.length) return null;
            if (!v.v.trim()) return remove();
            return api.send({ op: 'line', id: line.id, text: v.v }).then((r) => { if (r) toast('Line saved', { id: `career-line-${line.id}` }); return r; });
          }} />
      ) : (
        <Button type="button" variant="ghost" data-f={`line-${line.id}`} title="Edit" onClick={() => setOpen(true)}
          className="relative h-auto min-h-8 w-full shrink items-start justify-start py-1.5 pr-2 pl-5 text-left font-normal whitespace-normal wrap-anywhere before:absolute before:top-1.5 before:left-2 before:content-['•'/''] compact:min-h-11">
          <span>{line.text}{chip(line)}{offChip(line)}</span>
        </Button>
      )}
    </li>
  );
}

function AddLine({ job, api }: { job: JobView; api: Send }) {
  const key = `career:add:${job.id}`;
  const [open, setOpen] = useOpen(key);
  if (!open) return <Button type="button" variant="link" data-f={`add-${job.id}`} className={cn(LINK, 'ml-2')} onClick={() => setOpen(true)}>Add a line</Button>;
  return (
    <CareerForm draft={key} label="Add a line" home={`add-${job.id}`} onClose={() => setOpen(false)} save="Add" saved={{ v: '' }} fields={[{ key: 'v', label: 'New line', area: true }]}
      check={(v) => (v.v.trim() ? undefined : ['v', 'Type the line first.'])}
      send={(v) => api.send({ op: 'addLine', job: job.id, text: v.v })} />
  );
}

function Job({ job, first, folds, api }: { job: JobView; first: boolean; folds: Folds; api: Send }) {
  const key = `career:job:${job.id}`;
  const [editing, setEditing] = useOpen(key);
  const fold = `career-${job.id}`;
  const open = folds.open(fold, first);
  const Chevron = open ? ChevronDown : ChevronRight;
  if (editing) {
    return (
      <CareerForm draft={key} label={`Edit ${job.title}, ${job.employer}`} home={`job-${job.id}`} onClose={() => setEditing(false)}
        saved={{ title: job.title, employer: job.employer, place: job.place, dates: job.dates }}
        fields={[{ key: 'title', label: 'Title' }, { key: 'employer', label: 'Employer' }, { key: 'place', label: 'Place' }, { key: 'dates', label: 'Dates' }]}
        check={(v, changed) => {
          if (!v.title.trim()) return ['title', 'Type a title and an employer.'];
          if (!v.employer.trim()) return ['employer', 'Type a title and an employer.'];
          return changed.includes('dates') && normDates(v.dates) === null ? ['dates', DATES] : undefined;
        }}
        send={(v, changed) => changed.length ? api.send({ op: 'job', id: job.id, set: Object.fromEntries(changed.map((k) => [k, v[k]])) }).then((r) => { if (r) toast('Saved. Every new resume uses it.', { id: `career-job-${job.id}` }); return r; }) : null} />
    );
  }
  return (
    <section data-mark className="border-t py-3 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 wrap-anywhere">
          <h3 className="font-semibold">{job.title}</h3>
          <p>{[job.employer, job.dates].filter(Boolean).join(' · ')}</p>
          <p className="text-muted-foreground">{[job.place, job.source === 'linkedin' && 'from LinkedIn'].filter(Boolean).join(' · ')}</p>
        </div>
        <Button type="button" variant="ghost" data-f={`job-${job.id}`} className="size-9 shrink-0 compact:size-11" aria-label={`Edit ${job.title}, ${job.employer}`} title="Edit title, employer, place, dates" onClick={() => setEditing(true)}><Pencil aria-hidden /></Button>
      </div>
      <Button type="button" variant="ghost" aria-expanded={open} className="-ml-1 h-auto min-h-8 gap-1 px-1 font-normal text-muted-foreground compact:min-h-11" onClick={() => folds.set(fold, !open)}>
        <Chevron aria-hidden />{plural(job.lines.length, 'line')}{job.skills.length > 0 && ' and skills used'}
      </Button>
      {open && (
        <>
          <ul>{job.lines.map((l) => <Line key={l.id} line={l} jobId={job.id} api={api} />)}</ul>
          {job.skills.length > 0 && <p className="px-2 py-1 text-muted-foreground">Skills used: {job.skills.join(', ')}</p>}
          <AddLine job={job} api={api} />
        </>
      )}
    </section>
  );
}

function CertForm({ cert, onClose, api }: { cert?: Cert; onClose: () => void; api: Send }) {
  const id = cert?.id ?? 'new';
  const remove = cert && (async () => {
    const moved = watchMoved();
    const row = document.activeElement;
    const r = await api.send({ op: 'remove', id: cert.id });
    if (!r) return r;
    focusLater('cert-add', row, moved);
    api.undoable(`${cert.name} removed`, `career-cert-${cert.id}`, r.undo, () => at(`cert-${cert.id}`));
    return r;
  });
  return (
    <CareerForm draft={`career:cert:${id}`} label={cert ? `Edit ${cert.name}` : 'Add certification'} home={cert ? `cert-${cert.id}` : 'cert-add'} onClose={onClose} save={cert ? 'Save' : 'Add'} remove={remove}
      saved={{ name: cert?.name ?? '', issuer: cert?.issuer ?? '', year: cert?.year ?? '' }}
      fields={[{ key: 'name', label: 'Name' }, { key: 'issuer', label: 'Given by' }, { key: 'year', label: 'Year (optional)', numeric: true }]}
      check={(v) => {
        if (!v.name.trim()) return ['name', 'Type the name of the certification.'];
        return /^((19|20)\d{2})?$/.test(v.year.trim()) ? undefined : ['year', 'Write the year with four digits, like 2024.'];
      }}
      send={(v, changed) => (cert && !changed.length ? null : api.send({ op: 'cert', id: cert?.id ?? null, name: v.name, issuer: v.issuer, year: v.year })
        .then((r) => { if (r) toast(cert ? 'Certification saved' : 'Certification added', { id: `career-cert-${id}` }); return r; }))} />
  );
}

function Certification({ cert, api }: { cert: Cert; api: Send }) {
  const [open, setOpen] = useOpen(`career:cert:${cert.id}`);
  if (open) return <CertForm cert={cert} onClose={() => setOpen(false)} api={api} />;
  return (
    <div data-row className="flex items-start justify-between gap-2 py-2 text-sm">
      <div className="min-w-0 wrap-anywhere">
        <b>{cert.name}</b>{chip(cert)}
        <p className="text-muted-foreground">{[cert.issuer, cert.year].filter(Boolean).join(', ') || (cert.source === 'you' && 'Added by you')}</p>
      </div>
      <Button type="button" variant="ghost" data-f={`cert-${cert.id}`} className="size-9 shrink-0 compact:size-11" aria-label={`Edit ${cert.name}`} title="Edit or remove" onClick={() => setOpen(true)}><Pencil aria-hidden /></Button>
    </div>
  );
}

const HEAD = 'mt-4 mb-2 flex flex-wrap items-center justify-between gap-2';

export function CareerRecord({ career, folds, api, picks }: { career: NonNullable<CareerView['career']>; folds: Folds; api: Send; picks: React.ReactNode }) {
  const [adding, setAdding] = useOpen('career:cert:new');
  const prose = [...career.summary, ...career.lists];
  return (
    <>
      <section data-mark>
        <div className={HEAD}>
          <h2 tabIndex={-1} data-f="career-jobs" className="text-base font-semibold outline-none">Jobs <span className="font-normal text-muted-foreground">{career.jobs.length}</span></h2>
          <span className="text-sm text-muted-foreground">Press a line to change it</span>
        </div>
        {career.jobs.map((j, i) => <Job key={j.id} job={j} first={i === 0} folds={folds} api={api} />)}
      </section>
      <section data-mark className="border-t">
        <div className={HEAD}>
          <h2 tabIndex={-1} className="text-base font-semibold outline-none">Certifications <span className="font-normal text-muted-foreground">{career.certifications.length || ''}</span></h2>
          <Button type="button" variant="outline" data-f="cert-add" className={CONTROL} onClick={() => setAdding(true)}><Plus aria-hidden />Add certification</Button>
        </div>
        {career.certifications.map((c) => <Certification key={c.id} cert={c} api={api} />)}
        {!career.certifications.length && !adding && <p className="pb-2 text-sm text-muted-foreground">None on your resume or LinkedIn.</p>}
        {adding && <CertForm onClose={() => setAdding(false)} api={api} />}
      </section>
      {career.education.length > 0 && (
        <section data-mark className="border-t pb-2">
          <div className={HEAD}><h2 tabIndex={-1} className="text-base font-semibold outline-none">Education <span className="font-normal text-muted-foreground">{career.education.length}</span></h2></div>
          {career.education.map((e) => (
            <div key={e.id} className="py-1 text-sm wrap-anywhere"><p className="font-semibold">{e.degree}</p><p className="text-muted-foreground">{[e.school, e.year].filter(Boolean).join(' · ')}</p></div>
          ))}
        </section>
      )}
      {prose.length > 0 && (
        <div className="border-t">
          <Fold id="career-prose" title="Summary and skill lists" extra="from your resume" def={false} folds={folds}>
            {prose.map((l) => <p key={l.id} className="mb-1.5 text-sm wrap-anywhere">{l.text}{offChip(l)}</p>)}
          </Fold>
        </div>
      )}
      {picks}
    </>
  );
}
