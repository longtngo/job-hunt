import { useId, useState } from 'react';
import { parseCommand, type McpServerView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, inputRefused } from '@/api/client';
import { useAddMcpServer, useAiProbe, type AiProbe, type AiToolsData } from '@/api/hooks';
import { defaultTicked, FolderPicker, REDACTION } from './FolderPicker';

export const FLAG_OFF = 'Turned off on this server. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow it.';

/**
 * The red alert for a server that would not start, with its output.
 * `refusedRoots`: how many roots say their own reason in their own box, so the alert counts them and leaves the reasons there.
 * `id`: set when a field's aria-describedby points here. `hint`: what to do next, true for the form it sits in (the default is for a command).
 */
export function StartFailed({ tail, refused, refusedRoots = 0, id, hint = 'Check the command, then Test again.' }: { tail: string; refused?: boolean; refusedRoots?: number; id?: string; hint?: string }) {
  return (
    <div id={id} role="alert" className="my-2 rounded-lg bg-lo-soft px-3 py-2 text-sm text-lo">
      {refused ? (refusedRoots > 0 ? `${refusedRoots === 1 ? 'A report folder' : `${refusedRoots} report folders`} can't be used.` : "This report folder can't be used.") : `The server did not start. ${hint}`}
      {tail && !(refused && refusedRoots > 0) && <pre className="mt-1 overflow-x-auto text-xs whitespace-pre-wrap">{tail}</pre>}
    </div>
  );
}

/** Why there is no folder list: still loading, the probe call failed, or the server did not start (its tail, or a plain line without one). */
type Probe = { isError: boolean; data?: AiProbe; error?: unknown };
/** True when ProbeProblem says the listing failed (not still loading): the one test for a field to point at it. */
export const probeFailed = (probe: Probe) => probe.isError || !!probe.data;
/** True when the listing failed because of the folder itself: the server refused the path (400) or would not start on it. A machine problem (503, 500) is described but not the field's fault. */
export const probeFolderBad = (probe: Probe) => inputRefused(probe.error) || !!probe.data?.tail;
export function ProbeProblem({ probe, id, hint }: { probe: Probe; id?: string; hint: string }) {
  if (probe.data) return probe.data.tail ? <StartFailed tail={probe.data.tail} id={id} hint={hint} /> : <p id={id} className="text-sm text-muted-foreground">Couldn't list the folders.</p>;
  // The server's own reason (a 400 about the path, a 503 for reports-mcp missing) when it sent one; a bare 500 keeps the plain line.
  const why = probe.error instanceof ApiError && probe.error.status !== 500 ? probe.error.message : "Couldn't list the folders.";
  return <p id={probe.isError ? id : undefined} className="text-sm text-muted-foreground">{probe.isError ? why : 'Loading folders…'}</p>;
}

/** What a failed add says: the start output when there is one, else the server's own reason. `id`: the field it is about points here; `hint`: what to do next in this form. */
export const AddFailed = ({ e, id, hint }: { e: Error; id?: string; hint?: string }) => (e instanceof ApiError && e.tail !== undefined ? <StartFailed tail={e.tail} id={id} hint={hint} /> : <div id={id} role="alert" className="my-2 text-sm text-lo">{e.message}</div>);

/** A field's aria-describedby: the ids of the error elements on screen, space-separated; none when none. */
export const describedBy = (...ids: (string | false | undefined)[]) => ids.filter(Boolean).join(' ') || undefined;

/** The failure (if any) and the buttons both add forms end with. */
function FormFooter({ error, errorId, hint, disabled, onAdd, onBack, onClose }: { error: Error | null; errorId?: string; hint?: string; disabled: boolean; onAdd: () => void; onBack: () => void; onClose: () => void }) {
  return (
    <>
      {error && <AddFailed e={error} id={errorId} hint={hint} />}
      <div className="flex gap-2">
        <Button disabled={disabled} onClick={onAdd}>{error ? 'Test again' : 'Test and add'}</Button>
        <Button variant="ghost" onClick={onBack}>Back</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </>
  );
}

/** The command box, with the argv the app will run (or why it will not). The parser is the shared one the API runs. `addErrorId`: set while a failed add's error is on screen: the box points at it too. */
export function CommandField({ value, onChange, addErrorId, addRefused }: { value: string; onChange: (v: string) => void; addErrorId?: string; addRefused?: boolean }) {
  const p = value.trim() ? parseCommand(value) : null;
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>Command to start it</Label>
      <Input id={id} className="font-mono" value={value} aria-invalid={p?.ok === false || addRefused || undefined} aria-describedby={describedBy(p?.ok === false && `${id}-why`, addErrorId)} onChange={(e) => onChange(e.target.value)} />
      <p className="text-sm text-muted-foreground">Runs on the server as you, over stdin/stdout, with no shell.</p>
      {p?.ok && <ul data-testid="parsed" className="flex flex-wrap gap-1">{p.argv.map((a, i) => <li key={i} className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{a}</li>)}</ul>}
      {p?.ok === false && <p id={`${id}-why`} className="text-sm text-lo">{p.reason}</p>}
    </div>
  );
}

function ReportsForm({ root: initial, onBack, onClose, onAdded }: { root: string; onBack: () => void; onClose: () => void; onAdded: (s: McpServerView) => void }) {
  const [root, setRoot] = useState(initial);
  const [checked, setChecked] = useState(initial); // the root the folder list was read for: a blur commits it
  const probe = useAiProbe(checked);
  const rootId = useId();
  const add = useAddMcpServer();
  const addId = add.error ? `${rootId}-add` : undefined; // a failed add's error is on screen
  const folders = probe.data?.folders;
  const failed = !folders && probeFailed(probe); // ProbeProblem's error line is on screen
  const [picked, setPicked] = useState<string[] | null>(null);
  const ticked = picked ?? (folders ?? []).filter((f) => defaultTicked(f.name)).map((f) => f.name);
  return (
    <div className="grid gap-3">
      <b>Add Reports</b>
      <div className="grid gap-1.5">
        <Label htmlFor={rootId}>Reports folder</Label>
        <Input id={rootId} className="font-mono" value={root} aria-invalid={(failed && probeFolderBad(probe)) || inputRefused(add.error) || undefined} aria-describedby={describedBy(failed && `${rootId}-why`, addId)} onChange={(e) => { setRoot(e.target.value); if (add.isError) add.reset(); }} onBlur={() => { if (root !== checked) { setChecked(root); setPicked(null); } else if (failed && !probe.isFetching) void probe.refetch(); }} />
      </div>
      <div className="grid gap-1.5">
        <span className="text-sm font-medium">Folders it may read</span>
        {folders ? <FolderPicker folders={folders} ticked={ticked} onChange={setPicked} />
          : <ProbeProblem probe={probe} id={`${rootId}-why`} hint="Check the folder path, then leave the field to look again." />}
      </div>
      <p className="text-sm text-muted-foreground">{REDACTION}</p>
      <FormFooter error={add.error} errorId={addId} hint="Check the folder, then try again." disabled={!folders || add.isPending || root !== checked} onAdd={() => add.mutate({ kind: 'reports', name: 'Reports', root: checked, include: ticked }, { onSuccess: onAdded })} onBack={onBack} onClose={onClose} />
    </div>
  );
}

function CustomForm({ onBack, onClose, onAdded }: { onBack: () => void; onClose: () => void; onAdded: (s: McpServerView) => void }) {
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const add = useAddMcpServer();
  const nameId = useId();
  const addId = add.error ? `${nameId}-add` : undefined; // a failed add's error is on screen
  // The field a 400 names: `name: ...` is the Name box; the did-not-start response (it has a tail) and `command: ...` are the command box; any other error marks neither.
  const e = add.error;
  const nameBad = inputRefused(e) && e.message.startsWith('name: ');
  const commandBad = inputRefused(e) && (e.tail !== undefined || e.message.startsWith('command: '));
  return (
    <div className="grid gap-3">
      <b>Add custom MCP server</b>
      <div className="grid gap-1.5"><Label htmlFor={nameId}>Name</Label><Input id={nameId} value={name} aria-invalid={nameBad || undefined} aria-describedby={nameBad ? addId : undefined} onChange={(ev) => { setName(ev.target.value); if (nameBad) add.reset(); }} /></div>
      <CommandField value={command} onChange={(v) => { setCommand(v); if (add.isError && !nameBad) add.reset(); }} addErrorId={nameBad ? undefined : addId} addRefused={commandBad} />
      <FormFooter error={add.error} errorId={addId} hint="Check the command, then try again." disabled={!name.trim() || !parseCommand(command).ok || add.isPending} onAdd={() => add.mutate({ kind: 'custom', name, command }, { onSuccess: onAdded })} onBack={onBack} onClose={onClose} />
    </div>
  );
}

/** Add server, inline in the box: choose Reports or Custom, then that form. */
export function AddServer({ data, onClose, onAdded }: { data: AiToolsData; onClose: () => void; onAdded: (s: McpServerView) => void }) {
  const [choice, setChoice] = useState<'reports' | 'custom' | null>(null);
  const [step, setStep] = useState<'choose' | 'form'>('choose');
  const hasReports = data.servers.some((s) => s.kind === 'reports');
  const added = (s: McpServerView) => { onAdded(s); onClose(); };
  if (step === 'form' && choice === 'reports') return <ReportsForm root={data.reportsRoot} onBack={() => setStep('choose')} onClose={onClose} onAdded={added} />;
  if (step === 'form' && choice === 'custom') return <CustomForm onBack={() => setStep('choose')} onClose={onClose} onAdded={added} />;
  const opt = (id: 'reports' | 'custom', title: string, note: string, disabled: boolean) => (
    <label className={`flex gap-3 rounded-lg border p-3 ${disabled ? 'opacity-50' : ''}`}>
      <input type="radio" name="mcp-kind" checked={choice === id} aria-disabled={disabled || undefined} onChange={() => { if (!disabled) setChoice(id); }} />
      <span><b>{title}</b><span className="block text-sm text-muted-foreground">{note}</span></span>
    </label>
  );
  return (
    <div className="grid gap-2 border-t py-3">
      <b>Add server</b>
      {opt('reports', 'Reports', hasReports ? 'Already added. Add more report folders from its entry.' : 'Search your own engineering reports, read-only.', hasReports)}
      {opt('custom', 'Custom MCP server', data.customAllowed ? 'Any MCP server that runs on this machine, by its start command.' : FLAG_OFF, !data.customAllowed)}
      <div className="flex gap-2"><Button disabled={!choice} onClick={() => setStep('form')}>Next</Button><Button variant="ghost" onClick={onClose}>Cancel</Button></div>
    </div>
  );
}
