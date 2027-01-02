import { useEffect, useId, useRef, useState } from 'react';
import { CONTEXT_FOLDERS, parseCommand, type McpServerView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, inputRefused } from '@/api/client';
import { useAddMcpServer, useAiProbe, type AiProbe, type AiToolsData } from '@/api/hooks';
import { useUnsaved, wrongField } from '@/features/profile/leave';
import { Act, BOX, CONTROL } from '@/features/profile/SettingRow';
import { cn } from '@/lib/utils';
import { defaultTicked, FolderPicker, REDACTION } from './FolderPicker';

export const FLAG_OFF = 'Turned off on this server. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow it.';

/**
 * The red alert for a server that would not start, with its output.
 * `refusedRoots`: how many roots say their own reason in their own box, so the alert counts them and leaves the reasons there.
 * `id`: set when a field's aria-describedby points here. `hint`: what to do next, true for the form it sits in (the default is for a command). `folders`: it is about the context folders, which are read, not started.
 */
export function StartFailed({ tail, refused, id, folders, hint = 'Check the command, then test again.' }: { tail: string; refused?: boolean; id?: string; folders?: boolean; hint?: string }) {
  return (
    <div id={id} role="alert" className="my-2 rounded-lg bg-mid-soft px-3 py-2 text-sm text-mid">
      {refused ? "This context folder can't be used." : <><b>{folders ? 'The folders could not be read.' : 'The tool did not start.'}</b> {hint}</>}
      {tail && <pre className="mt-1 overflow-x-auto text-xs wrap-anywhere whitespace-pre-wrap">{tail}</pre>}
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
  if (probe.data) return probe.data.tail ? <StartFailed folders tail={probe.data.tail} id={id} hint={hint} /> : <p id={id} className="text-sm text-muted-foreground">Couldn't list the folders.</p>;
  // The server's own reason (a 400 about the path) when it sent one; a bare 500 keeps the plain line.
  const why = probe.error instanceof ApiError && probe.error.status !== 500 ? probe.error.message : "Couldn't list the folders.";
  return <p id={probe.isError ? id : undefined} className="text-sm text-muted-foreground">{probe.isError ? why : 'Loading folders…'}</p>;
}

/** What a failed add says: the start output when there is one, else the server's own reason. `id`: the field it is about points here; `hint`: what to do next in this form. */
export const AddFailed = ({ e, id, hint, folders }: { e: Error; id?: string; hint?: string; folders?: boolean }) => (e instanceof ApiError && e.tail !== undefined ? <StartFailed folders={folders} tail={e.tail} id={id} hint={hint} /> : <div id={id} role="alert" className="my-2 text-sm text-destructive">{e.message}</div>);

/** A field's aria-describedby: the ids of the error elements on screen, space-separated; none when none. */
export const describedBy = (...ids: (string | false | undefined)[]) => ids.filter(Boolean).join(' ') || undefined;

/** The failure (if any) and the buttons both add forms end with. */
function FormFooter({ error, errorId, hint, folders, busy, disabled, onAdd, onBack, onClose }: { error: Error | null; errorId?: string; hint?: string; folders?: boolean; busy: boolean; disabled: boolean; onAdd: () => void; onBack: () => void; onClose: () => void }) {
  return (
    <>
      {error && <AddFailed e={error} id={errorId} hint={hint} folders={folders} />}
      <div className="flex flex-wrap gap-2">
        <Act variant="default" busy={disabled || busy} onClick={onAdd}>{busy ? 'Testing…' : error ? 'Test again' : 'Test and add'}</Act>
        <Act onClick={onBack}>Back</Act>
        <Act variant="ghost" onClick={onClose}>Cancel</Act>
      </div>
    </>
  );
}

/** The command box, with the argv the app will run (or why it will not). The parser is the shared one the API runs. `addErrorId`: set while a failed add's error is on screen: the box points at it too. */
export function CommandField({ value, onChange, addErrorId, addRefused, tried, inputRef }: { value: string; onChange: (v: string) => void; addErrorId?: string; addRefused?: boolean; /** Save was asked for: an empty box says why too. */ tried?: boolean; inputRef?: React.Ref<HTMLInputElement> }) {
  const p = value.trim() || tried ? parseCommand(value) : null;
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>Command that starts it</Label>
      <Input ref={inputRef} id={id} className={cn('font-mono', CONTROL, BOX)} value={value} placeholder="npx -y my-notes-mcp --read-only" aria-invalid={p?.ok === false || addRefused || undefined} aria-describedby={describedBy(p?.ok === false && `${id}-why`, addErrorId)} onChange={(e) => onChange(e.target.value)} />
      <p className="text-muted-foreground">It runs on this computer as you, with no shell.</p>
      {p?.ok && <ul data-testid="parsed" aria-label="The app runs" className="flex flex-wrap items-center gap-1">{p.argv.map((a, i) => <li key={i} className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs wrap-anywhere">{a}</li>)}</ul>}
      {p?.ok === false && <p id={`${id}-why`} className="text-destructive">{p.reason}</p>}
    </div>
  );
}

/** A step's title takes focus when the step appears: the button that led to it is gone. */
function StepTitle({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return <h3 ref={ref} tabIndex={-1} className="font-semibold outline-none">{children}</h3>;
}

type Form = { add: ReturnType<typeof useAddMcpServer>; onBack: () => void; onClose: () => void; onAdded: (s: McpServerView) => void };

function ReportsForm({ root, setRoot, initial, save, add, onBack, onClose, onAdded }: Form & { root: string; setRoot: (v: string) => void; initial: string; save: React.RefObject<(() => Promise<boolean>) | null> }) {
  const [tried, setTried] = useState(false); // Save was asked for before the folders were listed
  const [checked, setChecked] = useState(root || initial); // the root the folder list was read for: a blur commits it
  const probe = useAiProbe(checked);
  const rootId = useId();
  const addId = add.error ? `${rootId}-add` : undefined; // a failed add's error is on screen
  const folders = probe.data?.folders;
  const failed = !folders && probeFailed(probe); // ProbeProblem's error line is on screen
  const [picked, setPicked] = useState<string[] | null>(null);
  const ticked = picked ?? (folders ?? []).filter((f) => defaultTicked(f.name)).map((f) => f.name);
  const ready = !!folders && root === checked;
  const body = () => ({ kind: 'reports' as const, name: CONTEXT_FOLDERS, root: checked, include: ticked });
  save.current = () => {
    if (ready) return add.mutateAsync(body()).then((s) => { onAdded(s); return true; }, () => false);
    setTried(true);
    return wrongField(() => document.getElementById(rootId));
  };
  const unread = tried && !ready && !failed; // a failed listing says why itself
  const read = () => { if (root !== checked) { setChecked(root); setPicked(null); } else if (failed && !probe.isFetching) void probe.refetch(); };
  return (
    <div className="grid gap-3">
      <StepTitle>Add context folders</StepTitle>
      <div className="grid gap-1.5">
        <Label htmlFor={rootId}>Context folder</Label>
        <Input id={rootId} className={cn('font-mono', CONTROL, BOX)} readOnly={add.isPending} value={root} aria-invalid={(failed && probeFolderBad(probe)) || inputRefused(add.error) || undefined} aria-describedby={describedBy(failed && `${rootId}-why`, addId, unread && `${rootId}-first`)} onChange={(e) => { setRoot(e.target.value); if (add.isError) add.reset(); }} onBlur={read} onKeyDown={(e) => { if (e.key === 'Enter') read(); }} />
        {unread && <p id={`${rootId}-first`} role="alert" className="text-destructive">Find its folders first.</p>}
        <div><Act onClick={read}>Find folders</Act></div>
      </div>
      <fieldset className="grid gap-1.5">
        <legend className="mb-1.5 font-medium">Folders it may read</legend>
        {folders ? <FolderPicker folders={folders} ticked={ticked} onChange={setPicked} />
          : <ProbeProblem probe={probe} id={`${rootId}-why`} hint="Check the folder path, then leave the field to look again." />}
      </fieldset>
      <p className="text-muted-foreground">{REDACTION}</p>
      <FormFooter error={add.error} errorId={addId} folders hint="Check the folder, then try again." busy={add.isPending} disabled={!ready} onAdd={() => add.mutate(body(), { onSuccess: onAdded })} onBack={onBack} onClose={onClose} />
    </div>
  );
}

function CustomForm({ name, setName, command, setCommand, add, onBack, onClose, onAdded, tried, nameId, commandBox }: Form & { name: string; setName: (v: string) => void; command: string; setCommand: (v: string) => void; tried: boolean; nameId: string; commandBox: React.Ref<HTMLInputElement> }) {
  const addId = add.error ? `${nameId}-add` : undefined; // a failed add's error is on screen
  // The field a 400 names: `name: ...` is the Name box; the did-not-start response (it has a tail) and `command: ...` are the command box; any other error marks neither.
  const e = add.error;
  const nameBad = inputRefused(e) && e.message.startsWith('name: ');
  const unnamed = tried && !name.trim();
  const commandBad = inputRefused(e) && (e.tail !== undefined || e.message.startsWith('command: '));
  return (
    <div className="grid gap-3">
      <StepTitle>Add an MCP server</StepTitle>
      <div className="grid gap-1.5"><Label htmlFor={nameId}>Name</Label><Input id={nameId} className={cn(CONTROL, BOX)} readOnly={add.isPending} value={name} placeholder="Notes" aria-invalid={nameBad || unnamed || undefined} aria-describedby={describedBy(nameBad && addId, unnamed && `${nameId}-first`)} onChange={(ev) => { setName(ev.target.value); if (nameBad) add.reset(); }} />{unnamed && <p id={`${nameId}-first`} role="alert" className="text-destructive">Give the tool a name.</p>}</div>
      <CommandField value={command} onChange={(v) => { setCommand(v); if (add.isError && !nameBad) add.reset(); }} addErrorId={nameBad ? undefined : addId} addRefused={commandBad} tried={tried} inputRef={commandBox} />
      <FormFooter error={add.error} errorId={addId} hint="Check the command, then try again." busy={add.isPending} disabled={!name.trim() || !parseCommand(command).ok} onAdd={() => add.mutate({ kind: 'custom', name, command }, { onSuccess: onAdded })} onBack={onBack} onClose={onClose} />
    </div>
  );
}

/** Add a tool, inline: which kind, then that form. What was typed stays through Back, and leaving the page asks. */
export function AddServer({ data, onClose, onAdded }: { data: AiToolsData; onClose: () => void; onAdded: (s: McpServerView) => void }) {
  const [step, setStep] = useState<'choose' | 'reports' | 'custom'>('choose');
  const [root, setRoot] = useState(data.reportsRoot);
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const add = useAddMcpServer();
  const reportsSave = useRef<(() => Promise<boolean>) | null>(null);
  const hasReports = data.servers.some((s) => s.kind === 'reports');
  const added = (s: McpServerView) => { onAdded(s); onClose(); };
  const nameId = useId();
  const commandBox = useRef<HTMLInputElement>(null);
  const [tried, setTried] = useState(false); // Save was asked for with the custom form incomplete
  const save = () => {
    // Back keeps what was typed: from the choice, Save goes to the form that holds it.
    const at = step !== 'choose' ? step : name.trim() || command.trim() ? 'custom' : 'reports';
    if (at === 'reports') {
      if (step === 'reports') return reportsSave.current!();
      setStep('reports');
      return wrongField(() => null);
    }
    if (name.trim() && parseCommand(command).ok) return add.mutateAsync({ kind: 'custom', name, command }).then((s) => { added(s); return true; }, () => false);
    setStep('custom');
    setTried(true);
    return wrongField(() => (name.trim() ? commandBox.current : document.getElementById(nameId)));
  };
  useUnsaved(root !== data.reportsRoot || !!name.trim() || !!command.trim(), { name: 'New tool', busy: add.isPending, save, discard: onClose });
  const back = () => { add.reset(); setStep('choose'); };
  const form = { add, onBack: back, onClose, onAdded: added };
  const opt = (id: 'reports' | 'custom', title: string, note: string, disabled: boolean) => (
    <button type="button" aria-disabled={disabled || undefined} onClick={() => { if (!disabled) setStep(id); }}
      className="grid min-h-11 gap-0.5 rounded-lg border border-input px-4 py-3 text-left hover:bg-muted aria-disabled:border-border aria-disabled:opacity-60">
      <b>{title}</b><span className="text-muted-foreground">{note}</span>
    </button>
  );
  return (
    <div className="mt-3 grid gap-3 rounded-lg border p-4 text-sm">
      {step === 'reports' ? <ReportsForm {...form} root={root} setRoot={setRoot} initial={data.reportsRoot} save={reportsSave} onAdded={(s) => added(s)} />
        : step === 'custom' ? <CustomForm {...form} name={name} setName={setName} command={command} setCommand={setCommand} tried={tried} nameId={nameId} commandBox={commandBox} />
        : (
          <>
            <StepTitle>Add a tool: which kind?</StepTitle>
            {opt('reports', CONTEXT_FOLDERS, hasReports ? 'Already added. Use Change folders to add more.' : 'The chat, essay drafts and the resume maker can search your own notes and reports, in folders you choose. Read-only.', hasReports)}
            {opt('custom', 'Another tool (MCP server)', data.customAllowed ? 'Any MCP server on this computer, by its start command.' : FLAG_OFF, !data.customAllowed)}
            <div><Act variant="ghost" onClick={onClose}>Cancel</Act></div>
          </>
        )}
    </div>
  );
}
