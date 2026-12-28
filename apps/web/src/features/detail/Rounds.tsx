import { useEffect, useId, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { copy, MAX_DAY, MIN_DAY, ROUND_OUTCOMES, RoundOutput, RoundPerson, type JobDetail, type Round, type RoundInput, type RunRow } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useAddRound, useDeleteRound, useLostSave, usePatchRound, useResearchRound, useRuns } from '@/api/hooks';
import { inputRefused } from '@/api/client';
import { useDraft, useDrafts, useSave } from '@/lib/drafts';
import { cn, safeJson } from '@/lib/utils';
import { isWeb, jobInSentence, shortDate } from '@/lib/format';
import { focusLost } from '@/lib/return-focus';
import { useRowGone } from '@/lib/too-soon';

const MAX_PEOPLE = 10; // the API's cap
// Each opening of a round form, on any card and in any panel, gets its own number. Its saves toast under it, so an older save that
// fails after a newer one saved (from another opening, or the panel opened again) is still the newest of its own and says so.
let openings = 0;
const useOpening = () => { const o = useRef(0); if (!o.current) o.current = ++openings; return o; };
type Row = { name: string; role: string; linkedinUrl: string };
type Draft = { kind: string; when: string; rows: Row[]; notes: string };
const blank: Row = { name: '', role: '', linkedinUrl: '' };
// datetime-local wants local wall time without a zone; the API wants an instant, so the form's value goes back out through toISOString.
// The max caps Chrome's year segment at four digits; without it a date typed straight through runs on into the year. min and max
// are the API's 2000-2100 bound: the browser refuses to submit a day outside them.
// eslint-disable-next-line no-restricted-syntax -- the offset is taken off first, so this reads back the local wall time
const toLocal = (iso: string) => new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60000).toISOString().slice(0, 16);

const LABEL: Record<string, string> = { name: 'name', role: 'role', linkedinUrl: 'LinkedIn link' };
const MAX_NAME = RoundPerson.shape.name.maxLength;
type Bad = { row: number; field: keyof Row };
// Plain wording for one interviewer's refused field (n counts from 1, as the form shows them); the client check and a server
// `people.N.field: …` both land here, so no raw path shows.
function personError({ row, field }: Bad, value: string): string {
  const who = `Interviewer ${row + 1}'s ${LABEL[field] ?? field}`;
  if (field === 'name') return `${who} must be at most ${MAX_NAME} characters`;
  if (field !== 'linkedinUrl') return `${who} was not accepted`;
  if (/\s/.test(value)) return `${who} can't contain spaces`;
  return /^https?:\/\//i.test(value) ? `${who} isn't a valid web address` : `${who} must start with http:// or https://`;
}

function RoundForm({ draftKey, initial, pending, error, onSubmit, onCancel, onShut, formRef }: { draftKey: string; initial?: Round; pending: boolean; error?: Error | null; onSubmit: (b: RoundInput) => void; onCancel: () => void; onShut: () => void; formRef?: React.Ref<HTMLFormElement> }) {
  const { value: { kind, when, rows, notes }, set: change, left } = useDraft<Draft>(draftKey, {
    kind: initial?.kind ?? '',
    when: initial?.scheduledAt ? toLocal(initial.scheduledAt) : '',
    rows: initial?.people.map((p) => ({ name: p.name, role: p.role ?? '', linkedinUrl: p.linkedinUrl ?? '' })) ?? [blank],
    notes: initial?.notes ?? '',
  });
  const setRows = (r: Row[]) => change('rows', r);
  // The field the client check refused, checked with the server's own rule (plus no spaces: Chrome's URL parser accepts some Node refuses).
  const [bad, setBad] = useState<Bad | null>(null);
  // The server's error is shown only for the save that got it: a client block or a new save hides the old one.
  const [showServer, setShowServer] = useState(true);
  // Rows sent with the last save, so a server `people.N` maps back to the row the user sees (nameless rows are not sent).
  const sent = useRef<number[]>([]);
  const addRef = useRef<HTMLButtonElement>(null);
  const errId = useId();
  const serverId = useId();
  const rowGone = useRowGone(rows.map((_, i) => i));
  const set = (i: number, k: keyof Row, v: string) => {
    setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
    if (bad?.row === i && bad.field === k) setBad(null);
  };
  const remove = (i: number) => {
    setRows(rows.filter((_, j) => j !== i));
    setBad(null);
    addRef.current?.focus(); // the × goes with its row
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return; // Enter in a read-only field still submits
    const kept = rows.flatMap((r, i) => (r.name.trim() ? [i] : []));
    const people = kept.map((i) => rows[i]).map((r) => ({ name: r.name.trim(), ...(r.role.trim() && { role: r.role.trim() }), ...(r.linkedinUrl.trim() && { linkedinUrl: r.linkedinUrl.trim() }) }));
    let found: Bad | null = null;
    for (const [j, p] of people.entries()) {
      const issue = p.linkedinUrl && /\s/.test(p.linkedinUrl) ? { path: ['linkedinUrl'] } : RoundPerson.safeParse(p).error?.issues[0];
      if (issue) { found = { row: kept[j], field: issue.path[0] as keyof Row }; break; }
    }
    setBad(found);
    setShowServer(!found);
    if (found) {
      (e.currentTarget as HTMLFormElement).querySelector<HTMLElement>(`[aria-label="${found.field === 'name' ? 'Name' : found.field === 'role' ? 'Role' : 'LinkedIn URL'} ${found.row + 1}"]`)?.focus();
      return;
    }
    sent.current = kept;
    onSubmit({ kind: kind.trim(), scheduledAt: when ? new Date(when).toISOString() : null, people, notes });
  };
  const message = error?.message;
  const serverPath = message?.match(/^people\.(\d+)\.(\w+): /);
  const serverRow = serverPath ? sent.current[Number(serverPath[1])] : undefined;
  const serverText = !message || !showServer ? undefined
    : serverPath ? personError({ row: serverRow ?? Number(serverPath[1]), field: serverPath[2] as keyof Row }, (serverRow !== undefined && rows[serverRow]?.[serverPath[2] as keyof Row]?.trim()) || '')
    : message;
  // The field a 400 names (a refusal of what was typed; any other error, or a path this form does not have, marks none).
  const named = serverText !== undefined && inputRefused(error) ? message?.match(/^(kind|scheduledAt|notes): /)?.[1] : undefined;
  const serverField = serverText !== undefined && inputRefused(error) && serverPath ? { row: serverRow ?? Number(serverPath[1]), field: serverPath[2] as keyof Row } : null;
  const flag = (on: boolean) => (on ? { 'aria-invalid': true, 'aria-describedby': serverId } : {});
  const invalid = (i: number, f: keyof Row) => (bad?.row === i && bad.field === f ? { 'aria-invalid': true, 'aria-describedby': errId } : flag(serverField?.row === i && serverField.field === f));
  return (
    // data-own-escape: Escape is the form's Cancel and only that; the job stays for the next press.
    <form ref={formRef} data-own-escape onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); if (!pending) onShut(); } }} onSubmit={submit} className="my-2 grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg border p-4">
      <b>{initial ? `Edit round ${initial.n}` : 'New round'}</b>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="grid content-start gap-1"><Label htmlFor="r-kind">What kind of round</Label><Input id="r-kind" readOnly={pending} autoFocus={!left} {...flag(named === 'kind')} value={kind} onChange={(e) => change('kind', e.target.value)} /><span className="text-xs text-muted-foreground">For example: Technical, live coding</span></div>
        <div className="grid content-start gap-1"><Label htmlFor="r-when">Date and time</Label><Input id="r-when" readOnly={pending} {...flag(named === 'scheduledAt')} type="datetime-local" min={`${MIN_DAY}T00:00`} max={`${MAX_DAY}T23:59`} value={when} onChange={(e) => change('when', e.target.value)} /></div>
      </div>
      {rows.map((r, i) => (
        <div key={i} role="group" aria-label={`Interviewer ${i + 1}`} className={cn('flex items-start gap-2', i > 0 && 'max-sm:border-t max-sm:pt-2')}>
          <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-3">
            <Input readOnly={pending} aria-label={`Name ${i + 1}`} placeholder="Name" {...invalid(i, 'name')} value={r.name} onChange={(e) => set(i, 'name', e.target.value)} />
            <Input readOnly={pending} aria-label={`Role ${i + 1}`} placeholder="Role" {...invalid(i, 'role')} value={r.role} onChange={(e) => set(i, 'role', e.target.value)} />
            <Input readOnly={pending} aria-label={`LinkedIn URL ${i + 1}`} placeholder="LinkedIn URL" {...invalid(i, 'linkedinUrl')} value={r.linkedinUrl} onChange={(e) => set(i, 'linkedinUrl', e.target.value)} />
          </div>
          <Button type="button" variant="ghost" size="icon" className="size-9 max-[839px]:size-11" disabled={pending} title={`Remove interviewer ${i + 1}`} aria-label={`Remove interviewer ${i + 1}`} onClick={(e) => { if (!rowGone(e)) remove(i); }}><X /></Button>
        </div>
      ))}
      {bad && <p id={errId} role="alert" className="text-xs text-lo">{personError(bad, rows[bad.row]?.[bad.field].trim() ?? '')}</p>}
      <div><Button ref={addRef} type="button" variant="ghost" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[839px]:min-h-11" disabled={pending || rows.length >= MAX_PEOPLE} onClick={() => setRows([...rows, blank])}><Plus />Add an interviewer</Button></div>
      <div className="grid gap-1"><Label htmlFor="r-notes">Notes for round</Label><Textarea id="r-notes" readOnly={pending} {...flag(named === 'notes')} rows={2} value={notes} onChange={(e) => change('notes', e.target.value)} /></div>
      {serverText && <p id={serverId} role="alert" className="text-xs text-lo">{serverText}</p>}
      <div className="flex flex-wrap gap-2"><Button type="submit" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[839px]:min-h-11" disabled={pending || !kind.trim()}>{pending ? 'Saving...' : 'Save round'}</Button><Button type="button" variant="outline" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[839px]:min-h-11" disabled={pending} onClick={onCancel}>Cancel</Button></div>
    </form>
  );
}

// What research found for one round (`runs`: THIS round's runs, oldest first): the newest finished run,
// and the newest run's error when it failed (the older result, if any, stays below it). While one is in flight the button says so.
function RoundResearch({ runs }: { runs: RunRow[] }) {
  const newest = runs.at(-1);
  const done = runs.filter((x) => x.state === 'done').at(-1);
  const out = done && RoundOutput.safeParse(safeJson(done.outputJson));
  return (
    <>
      {newest?.state === 'failed' && <p role="alert" className="mt-2 text-xs text-lo">{newest.error?.split('\n')[0] || 'Research failed.'}</p>}
      {done && out && (out.success ? (
        <div className="mt-2 rounded-md bg-background p-3 wrap-anywhere">
          <div className="text-xs text-muted-foreground">Researched {shortDate(done.createdAt)}:</div>
          {out.data.people.map((p, i) => (
            <p key={i} className="mt-1"><b>{p.name}</b> {p.summary}{p.sources.map((u) => <span key={u}> {isWeb(u) ? <a href={u} target="_blank" rel="noopener noreferrer" className="text-primary underline">{u.replace(/^https?:\/\//i, '')}</a> : <span className="text-muted-foreground">{u}</span>}</span>)}</p>
          ))}
          <div className="mt-2 grid grid-cols-2 gap-3 empty:hidden @max-[440px]:grid-cols-[minmax(0,1fr)]">
            {out.data.likelyTopics.length > 0 && <div><b>Likely topics</b><ul className="list-disc pl-[18px]">{out.data.likelyTopics.map((t) => <li key={t}>{t}</li>)}</ul></div>}
            {out.data.tips.length > 0 && <div><b>Tips</b><ul className="list-disc pl-[18px]">{out.data.tips.map((t) => <li key={t}>{t}</li>)}</ul></div>}
          </div>
        </div>
      ) : <p className="mt-2 text-xs text-lo">This run's output could not be read.</p>)}
    </>
  );
}

// A round's day with its weekday.
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function RoundCard({ r, d, onDeleted }: { r: Round; d: JobDetail; onDeleted: () => void }) {
  const jobId = d.id;
  const track = useLostSave();
  const drafts = useDrafts<Draft>();
  const [editing, setEditing] = useState(() => drafts.has(`edit-${r.id}`));
  const [confirming, setConfirming] = useState(false);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  // Edit goes while its form is open: once the form closes, focus it held goes back there.
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !editing && focusLost(editRef.current)) editRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const del = useDeleteRound();
  const research = useResearchRound();
  // Apart: the edit form shows the edit's error, the card the outcome's; one save never clears the other's.
  const edit = usePatchRound();
  const outcome = usePatchRound();
  const runs = (useRuns(jobId, 'round').data ?? []).filter((x) => x.roundId === r.id);
  // A second run would supersede the one in flight, so the button waits for it.
  const busy = research.isPending || runs.some((x) => x.state === 'queued' || x.state === 'running');
  // Openings of the edit form are numbered: an edit settles for the opening it was made from. Closed since, its error has nowhere to show
  // (a toast says it) and its success must not close a form opened again. One save per opening: Save round is disabled while it is out.
  // mutateAsync: mutate's callbacks never fire once the card is gone (panel closed, section collapsed); a success then sets state and
  // focuses refs of a card that is gone, which does nothing.
  const opening = useOpening();
  // Escape shuts the form and keeps the words; only Cancel (`closeEdit`) drops them.
  const shutEdit = () => { opening.current = ++openings; edit.reset(); setEditing(false); };
  const closeEdit = () => { editSave.drop(); shutEdit(); };
  const editSave = useSave(`edit-${r.id}`, () => setEditing(false));
  const saveEdit = (b: RoundInput) => {
    const at = opening.current;
    const mine = () => opening.current === at;
    const t = track(`round-${r.id}-edit-${at}`, copy.lost.roundSave(r.n, jobInSentence(d)), mine);
    editSave.save(() => edit.mutateAsync({ id: r.id, ...b }), () => { if (mine()) closeEdit(); }, t.failed);
  };
  const setOutcome = (v: string) => {
    const t = track(`round-${r.id}-outcome`, copy.lost.roundSave(r.n, jobInSentence(d)));
    outcome.mutateAsync({ id: r.id, outcome: v as Round['outcome'] & string }).catch(t.failed);
  };
  if (editing) return <RoundForm draftKey={`edit-${r.id}`} initial={r} pending={editSave.busy} error={edit.error} onCancel={closeEdit} onShut={shutEdit} onSubmit={saveEdit} />;
  return (
    <section aria-label={`Round ${r.n}`} className="my-2 rounded-lg border p-4">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1 basis-40">
          <h4 className="font-semibold wrap-anywhere">Round {r.n}: {r.kind}</h4>
          <p className="text-muted-foreground">{r.scheduledAt ? when(r.scheduledAt) : 'Not scheduled'}</p>
        </div>
        <Select value={r.outcome ?? 'Pending'} onValueChange={setOutcome}>
          <SelectTrigger aria-label={`Outcome of round ${r.n}`} className="max-[839px]:data-[size=default]:h-11"><SelectValue /></SelectTrigger>
          <SelectContent>{ROUND_OUTCOMES.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {r.people.length > 0 && (
        <div className="mt-1 wrap-anywhere">With {r.people.map((p, i) => (
          <span key={i}>{i > 0 && ', '}{p.linkedinUrl ? <a href={p.linkedinUrl} target="_blank" rel="noopener noreferrer" className="text-primary underline">{p.name}</a> : p.name}{p.role && ` (${p.role})`}</span>
        ))}</div>
      )}
      {(outcome.error ?? del.error) && <p role="alert" className="mt-1 text-xs text-lo">{(outcome.error ?? del.error)?.message}</p>}
      {r.notes && <p className="mt-1 whitespace-pre-line wrap-anywhere">{r.notes}</p>}
      <RoundResearch runs={runs} />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="outline" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[839px]:min-h-11" disabled={busy} onClick={() => research.mutate(r.id)}>{busy ? 'Researching…' : runs.some((x) => x.state === 'done' || x.state === 'failed') ? 'Research again' : 'Research this round'}</Button>
        <Button ref={editRef} variant="ghost" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[839px]:min-h-11" data-edit={r.id} aria-label={`Edit round ${r.n}`} onClick={() => setEditing(true)}>Edit</Button>
        <Button ref={deleteRef} variant="ghost" className="h-auto min-h-9 max-w-full shrink whitespace-normal max-[839px]:min-h-11" aria-label={`Delete round ${r.n}`} disabled={busy} onClick={() => setConfirming(true)}>Delete</Button>
      </div>
      {confirming && (
        // data-own-escape: Escape here cancels the confirm; the panel leaves it alone.
        <div data-own-escape className="mt-2 flex flex-wrap items-center gap-1.5 text-xs" onKeyDown={(e) => { if (e.key === 'Escape') { setConfirming(false); deleteRef.current?.focus(); } }}>
          <span>Delete round {r.n} and its research?</span>
          <Button size="sm" variant="destructive" onClick={() => { setConfirming(false); deleteRef.current?.focus(); const t = track(`round-${r.id}-delete`, copy.lost.roundDelete(r.n, jobInSentence(d))); del.mutateAsync(r.id).then(onDeleted, t.failed); }}>Delete</Button>
          {/* Keep is the safe default, so it takes focus; going back returns it to Delete round. */}
          <Button size="sm" variant="ghost" autoFocus onClick={() => { setConfirming(false); deleteRef.current?.focus(); }}>Keep</Button>
        </div>
      )}
    </section>
  );
}

export function Rounds({ d }: { d: JobDetail }) {
  const drafts = useDrafts<Draft>();
  const [adding, setAdding] = useState(() => drafts.has(`new-${d.id}`));
  const add = useAddRound();
  const track = useLostSave();
  // Openings numbered, as for the edit form: an add settles for the opening it was made from.
  const opening = useOpening();
  const shutAdd = () => { opening.current = ++openings; add.reset(); setAdding(false); };
  const closeAdd = () => { addSave.drop(); shutAdd(); };
  const addSave = useSave(`new-${d.id}`, () => setAdding(false));
  const addRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // Add a round goes while its form is open: once the form closes, focus it held goes back there.
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !adding && focusLost(addRef.current)) addRef.current?.focus();
    was.current = adding;
  }, [adding]);
  const list = useRef<HTMLElement>(null);
  // After a delete: the next round's Edit, else Add a round, else the open add form's first field (the form hides that button).
  const afterDelete = (next?: number) => (list.current?.querySelector<HTMLElement>(`[data-edit="${next}"]`) ?? addRef.current ?? formRef.current?.querySelector<HTMLElement>('input'))?.focus();
  const id = useId();
  return (
    <section ref={list} aria-labelledby={id} className="pt-6 first:pt-0">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 id={id} className="flex-1 text-sm font-semibold">Interview rounds</h3>
        {!adding && <Button ref={addRef} variant="outline" className="h-auto min-h-9 max-w-full shrink whitespace-normal compact:min-h-11" onClick={() => setAdding(true)}><Plus />Add a round</Button>}
      </div>
      {adding && <RoundForm draftKey={`new-${d.id}`} formRef={formRef} pending={addSave.busy} error={add.error} onCancel={closeAdd} onShut={shutAdd} onSubmit={(input) => {
        const at = opening.current;
        const mine = () => opening.current === at;
        const t = track(`round-add-${d.id}-${at}`, copy.lost.roundAdd(jobInSentence(d)), mine);
        addSave.save(() => add.mutateAsync({ id: d.id, input }), () => { if (mine()) closeAdd(); }, t.failed);
      }} />}
      {d.rounds.map((r, i) => <RoundCard key={r.id} r={r} d={d} onDeleted={() => afterDelete(d.rounds[i + 1]?.id)} />)}
      {!d.rounds.length && !adding && <p className="text-muted-foreground">None yet. Add one to get likely questions and tips for it.</p>}
    </section>
  );
}
