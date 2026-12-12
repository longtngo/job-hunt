import { useId, useState } from 'react';
import { parseCommand, type McpServerView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError } from '@/api/client';
import { useAddMcpServer, useAiProbe, type AiProbe, type AiToolsData } from '@/api/hooks';
import { defaultTicked, FolderPicker, REDACTION } from './FolderPicker';

export const FLAG_OFF = 'Turned off on this server. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow it.';

/** The red alert for a server that would not start, with its output. */
/** `refusedRoots`: how many roots say their own reason in their own box, so the alert counts them and leaves the reasons there. */
/** `id`: set when a field's aria-describedby points here. */
export function StartFailed({ tail, refused, refusedRoots = 0, id }: { tail: string; refused?: boolean; refusedRoots?: number; id?: string }) {
  return (
    <div id={id} role="alert" className="my-2 rounded-lg bg-lo-soft px-3 py-2 text-sm text-lo">
      {refused ? (refusedRoots > 0 ? `${refusedRoots === 1 ? 'A report folder' : `${refusedRoots} report folders`} can't be used.` : "This report folder can't be used.") : 'The server did not start. Check the command, then Test again.'}
      {tail && !(refused && refusedRoots > 0) && <pre className="mt-1 overflow-x-auto text-xs whitespace-pre-wrap">{tail}</pre>}
    </div>
  );
}

/** Why there is no folder list: still loading, the probe call failed, or the server did not start (its tail, or a plain line without one). */
type Probe = { isError: boolean; data?: AiProbe };
/** True when ProbeProblem says the listing failed (not still loading): the one test for a field to point at it. */
export const probeFailed = (probe: Probe) => probe.isError || !!probe.data;
export function ProbeProblem({ probe, id }: { probe: Probe; id?: string }) {
  if (probe.data) return probe.data.tail ? <StartFailed tail={probe.data.tail} id={id} /> : <p id={id} className="text-sm text-muted-foreground">Couldn't list the folders.</p>;
  return <p id={probe.isError ? id : undefined} className="text-sm text-muted-foreground">{probe.isError ? "Couldn't list the folders." : 'Loading folders…'}</p>;
}

/** What a failed add says: the start output when there is one, else the server's own reason. */
export const AddFailed = ({ e }: { e: Error }) => (e instanceof ApiError && e.tail !== undefined ? <StartFailed tail={e.tail} /> : <div role="alert" className="my-2 text-sm text-lo">{e.message}</div>);

/** The failure (if any) and the buttons both add forms end with. */
function FormFooter({ error, disabled, onAdd, onBack, onClose }: { error: Error | null; disabled: boolean; onAdd: () => void; onBack: () => void; onClose: () => void }) {
  return (
    <>
      {error && <AddFailed e={error} />}
      <div className="flex gap-2">
        <Button disabled={disabled} onClick={onAdd}>{error ? 'Test again' : 'Test and add'}</Button>
        <Button variant="ghost" onClick={onBack}>Back</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </>
  );
}

/** The command box, with the argv the app will run (or why it will not). The parser is the shared one the API runs. */
export function CommandField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const p = value.trim() ? parseCommand(value) : null;
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>Command to start it</Label>
      <Input id={id} className="font-mono" value={value} aria-invalid={p?.ok === false || undefined} aria-describedby={p?.ok === false ? `${id}-why` : undefined} onChange={(e) => onChange(e.target.value)} />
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
  const folders = probe.data?.folders;
  const failed = !folders && probeFailed(probe); // ProbeProblem's error line is on screen
  const [picked, setPicked] = useState<string[] | null>(null);
  const ticked = picked ?? (folders ?? []).filter((f) => defaultTicked(f.name)).map((f) => f.name);
  return (
    <div className="grid gap-3">
      <b>Add Reports</b>
      <div className="grid gap-1.5">
        <Label htmlFor={rootId}>Reports folder</Label>
        <Input id={rootId} className="font-mono" value={root} aria-invalid={failed || undefined} aria-describedby={failed ? `${rootId}-why` : undefined} onChange={(e) => setRoot(e.target.value)} onBlur={() => { if (root !== checked) { setChecked(root); setPicked(null); } }} />
      </div>
      <div className="grid gap-1.5">
        <span className="text-sm font-medium">Folders it may read</span>
        {folders ? <FolderPicker folders={folders} ticked={ticked} onChange={setPicked} />
          : <ProbeProblem probe={probe} id={`${rootId}-why`} />}
      </div>
      <p className="text-sm text-muted-foreground">{REDACTION}</p>
      <FormFooter error={add.error} disabled={!folders || add.isPending || root !== checked} onAdd={() => add.mutate({ kind: 'reports', name: 'Reports', root: checked, include: ticked }, { onSuccess: onAdded })} onBack={onBack} onClose={onClose} />
    </div>
  );
}

function CustomForm({ onBack, onClose, onAdded }: { onBack: () => void; onClose: () => void; onAdded: (s: McpServerView) => void }) {
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const add = useAddMcpServer();
  const nameId = useId();
  return (
    <div className="grid gap-3">
      <b>Add custom MCP server</b>
      <div className="grid gap-1.5"><Label htmlFor={nameId}>Name</Label><Input id={nameId} value={name} onChange={(e) => setName(e.target.value)} /></div>
      <CommandField value={command} onChange={setCommand} />
      <FormFooter error={add.error} disabled={!name.trim() || !parseCommand(command).ok || add.isPending} onAdd={() => add.mutate({ kind: 'custom', name, command }, { onSuccess: onAdded })} onBack={onBack} onClose={onClose} />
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
      <input type="radio" name="mcp-kind" checked={choice === id} disabled={disabled} onChange={() => setChoice(id)} />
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
