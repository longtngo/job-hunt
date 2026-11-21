import { useState } from 'react';
import { ROUND_OUTCOMES, RoundOutput, type JobDetail, type Round, type RoundInput, type RunRow } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useAddRound, usePatchRound, useResearchRound, useRuns } from '@/api/hooks';
import { safeJson } from '@/lib/utils';
import { dateTime, shortDate } from '@/lib/format';

const MAX_PEOPLE = 10; // the API's cap
type Row = { name: string; role: string; linkedinUrl: string };
const blank: Row = { name: '', role: '', linkedinUrl: '' };
// datetime-local wants local wall time without a zone; the API wants an instant, so the form's value goes back out through toISOString.
// The max caps Chrome's year segment at four digits; without it a date typed straight through runs on into the year.
const toLocal = (iso: string) => new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60000).toISOString().slice(0, 16);

function RoundForm({ initial, pending, error, onSubmit, onCancel }: { initial?: Round; pending: boolean; error?: string; onSubmit: (b: RoundInput) => void; onCancel: () => void }) {
  const [kind, setKind] = useState(initial?.kind ?? '');
  const [when, setWhen] = useState(initial?.scheduledAt ? toLocal(initial.scheduledAt) : '');
  const [rows, setRows] = useState<Row[]>(initial?.people.map((p) => ({ name: p.name, role: p.role ?? '', linkedinUrl: p.linkedinUrl ?? '' })) ?? [blank]);
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const set = (i: number, k: keyof Row, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const people = rows.filter((r) => r.name.trim()).map((r) => ({ name: r.name.trim(), ...(r.role.trim() && { role: r.role.trim() }), ...(r.linkedinUrl.trim() && { linkedinUrl: r.linkedinUrl.trim() }) }));
    onSubmit({ kind: kind.trim(), scheduledAt: when ? new Date(when).toISOString() : null, people, notes });
  };
  return (
    <form onSubmit={submit} className="my-2 grid gap-2 rounded-md border p-3">
      <div className="grid grid-cols-2 gap-2">
        <div className="grid gap-1"><Label htmlFor="r-kind">Kind</Label><Input id="r-kind" value={kind} placeholder="Technical: live coding" onChange={(e) => setKind(e.target.value)} /></div>
        <div className="grid gap-1"><Label htmlFor="r-when">Date and time</Label><Input id="r-when" type="datetime-local" max="9999-12-31T23:59" value={when} onChange={(e) => setWhen(e.target.value)} /></div>
      </div>
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-3 gap-2">
          <Input aria-label={`Name ${i + 1}`} placeholder="Name" value={r.name} onChange={(e) => set(i, 'name', e.target.value)} />
          <Input aria-label={`Role ${i + 1}`} placeholder="Role" value={r.role} onChange={(e) => set(i, 'role', e.target.value)} />
          <Input aria-label={`LinkedIn URL ${i + 1}`} placeholder="LinkedIn URL" value={r.linkedinUrl} onChange={(e) => set(i, 'linkedinUrl', e.target.value)} />
        </div>
      ))}
      <div><Button type="button" variant="outline" size="sm" disabled={rows.length >= MAX_PEOPLE} onClick={() => setRows([...rows, blank])}>Add person</Button></div>
      <div className="grid gap-1"><Label htmlFor="r-notes">Notes for round</Label><Textarea id="r-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      {error && <p role="alert" className="text-xs text-lo">{error}</p>}
      <div className="flex gap-1.5"><Button type="submit" size="sm" disabled={pending || !kind.trim()}>Save round</Button><Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button></div>
    </form>
  );
}

const isWeb = (u: string) => /^https?:\/\//i.test(u);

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
        <div className="mt-2 text-[13px]">
          <div className="text-xs text-muted-foreground">Researched {shortDate(done.createdAt)}:</div>
          {out.data.people.map((p, i) => (
            <p key={i} className="mt-1"><b>{p.name}</b> {p.summary}{p.sources.map((u) => <span key={u}> {isWeb(u) ? <a href={u} target="_blank" rel="noopener noreferrer" className="text-primary underline">{u.replace(/^https?:\/\//i, '')}</a> : <span className="text-muted-foreground">{u}</span>}</span>)}</p>
          ))}
          {out.data.likelyTopics.length > 0 && <div className="mt-1"><b className="text-xs">Likely topics</b><ul className="list-disc pl-[18px]">{out.data.likelyTopics.map((t) => <li key={t}>{t}</li>)}</ul></div>}
          {out.data.tips.length > 0 && <div className="mt-1"><b className="text-xs">Tips</b><ul className="list-disc pl-[18px]">{out.data.tips.map((t) => <li key={t}>{t}</li>)}</ul></div>}
        </div>
      ) : <p className="mt-2 text-xs text-lo">This run's output could not be read.</p>)}
    </>
  );
}

function RoundCard({ r, jobId }: { r: Round; jobId: number }) {
  const [editing, setEditing] = useState(false);
  const research = useResearchRound();
  const patch = usePatchRound();
  const runs = (useRuns(jobId, 'round').data ?? []).filter((x) => x.roundId === r.id);
  // A second run would supersede the one in flight, so the button waits for it.
  const busy = research.isPending || runs.some((x) => x.state === 'queued' || x.state === 'running');
  if (editing) return <RoundForm initial={r} pending={patch.isPending} error={patch.error?.message} onCancel={() => setEditing(false)} onSubmit={(b) => patch.mutate({ id: r.id, ...b }, { onSuccess: () => setEditing(false) })} />;
  return (
    <div className="my-2 rounded-md border px-3 py-2.5">
      <div className="flex flex-wrap items-baseline gap-2">
        <b>Round {r.n}</b><span>{r.kind}</span>
        <span className="text-xs text-muted-foreground">{r.scheduledAt ? dateTime(r.scheduledAt) : 'Not scheduled'}</span>
        <Select value={r.outcome ?? 'Pending'} onValueChange={(v) => patch.mutate({ id: r.id, outcome: v as Round['outcome'] & string })}>
          <SelectTrigger size="sm" aria-label={`Outcome of round ${r.n}`} className="ml-auto"><SelectValue /></SelectTrigger>
          <SelectContent>{ROUND_OUTCOMES.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {r.people.length > 0 && (
        <div className="mt-1 text-xs text-muted-foreground">With: {r.people.map((p, i) => (
          <span key={i}>{i > 0 && ', '}{p.linkedinUrl ? <a href={p.linkedinUrl} target="_blank" rel="noopener noreferrer" className="text-primary underline">{p.name}</a> : p.name}{p.role && ` (${p.role})`}</span>
        ))}</div>
      )}
      {patch.error && <p role="alert" className="mt-1 text-xs text-lo">{patch.error.message}</p>}
      {r.notes && <p className="mt-1 text-xs whitespace-pre-line">{r.notes}</p>}
      <RoundResearch runs={runs} />
      <div className="mt-2 flex gap-1.5">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => research.mutate(r.id)}>{busy ? 'Researching…' : 'Research this round'}</Button>
        <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Edit</Button>
      </div>
    </div>
  );
}

export function Rounds({ d }: { d: JobDetail }) {
  const [adding, setAdding] = useState(false);
  const add = useAddRound();
  return (
    <>
      {d.rounds.length ? d.rounds.map((r) => <RoundCard key={r.id} r={r} jobId={d.id} />) : <p className="text-xs text-muted-foreground">No rounds yet.</p>}
      {adding
        ? <RoundForm pending={add.isPending} error={add.error?.message} onCancel={() => setAdding(false)} onSubmit={(input) => add.mutate({ id: d.id, input }, { onSuccess: () => setAdding(false) })} />
        : <Button size="sm" variant="outline" onClick={() => setAdding(true)}>Add round</Button>}
    </>
  );
}
