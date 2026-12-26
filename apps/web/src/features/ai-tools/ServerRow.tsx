import { useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { parseCommand, type McpServerView, type ReportsRootView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { rootsPatch, rootsRemove, useAiProbe, usePatchMcpServer, usePatchMcpServerInline, useRemoveMcpServer, useTestMcpServer } from '@/api/hooks';
import { ago, fileCount, plural } from '@/lib/format';
import { useUnsaved, wrongField } from '@/features/profile/leave';
import { Act, CONTROL, DANGER, Toggle, undoable, WARN } from '@/features/profile/SettingRow';
import { cn } from '@/lib/utils';
import { CommandField, FLAG_OFF, ProbeProblem, StartFailed } from './AddServer';
import { AddRoot } from './AddRoot';
import { useFeatureSwitch } from './FeatureGrid';
import { filesIn, FolderPicker, REDACTION } from './FolderPicker';

/** The entry's patch, add and remove mutations, shared by every control so none sends a full-list PATCH while another is in flight. */
type Edits = { patch: ReturnType<typeof usePatchMcpServer>; add: ReturnType<typeof usePatchMcpServerInline>; remove: ReturnType<typeof useRemoveMcpServer>; roots: ReportsRootView[] };
const busy = ({ patch, add, remove }: Edits) => patch.isPending || add.isPending || remove.isPending;

/** One root of the Reports server: the folders it may read. The folder list comes from a probe of the root; a tick patches the full roots list, the other roots as they were. */
function Folders({ s, r, e }: { s: McpServerView; r: ReportsRootView; e: Edits }) {
  const [open, setOpen] = useState(false);
  const none = r.include.length === 0;
  const shown = open || none;
  const probe = useAiProbe(r.root, shown); // nothing is started until the part is open
  const listed = probe.data?.folders ?? r.folders; // a fresh probe replaces the stored list
  const folders = probe.data ? probe.data.folders : r.folders; // and a failed one shows why, not the old list
  const files = listed && filesIn(listed, r.include);
  const several = e.roots.length > 1;
  return (
    <Collapsible open={shown} onOpenChange={setOpen} className="mt-2">
      <CollapsibleTrigger className="min-h-9 text-left text-sm font-medium max-[839px]:min-h-11">Folders it may read · {none ? 'none ticked' : listed ? `${r.include.length} of ${plural(listed.length, 'folder')}, ${fileCount(files ?? 0)}` : `${plural(r.include.length, 'folder')} ticked`}</CollapsibleTrigger>
      <CollapsibleContent className="mt-2 grid gap-2">
        {none && <div className={WARN}>{several ? `No folder ticked in ${r.name}: features that use Reports will find nothing there.` : 'No folder ticked: features that use Reports will find nothing.'}</div>}
        {folders ? <FolderPicker folders={folders} ticked={r.include} disabled={busy(e)} onChange={(names) => e.patch.mutate(rootsPatch(s.id, e.roots, e.roots.map((x) => ({ root: x.root, include: x === r ? names : x.include }))))} />
          : <ProbeProblem probe={probe} hint="Check that the report folder still exists." />}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A root's heading, its trash, and its folders. The last root's trash removes the whole server: a Reports server never has no roots. */
function RootSection({ s, r, e }: { s: McpServerView; r: ReportsRootView; e: Edits }) {
  const last = e.roots.length === 1;
  return (
    <div role="group" aria-label={r.name} className="mt-2 rounded-[10px] border p-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0">
          <b className="mr-1.5 inline-block max-w-48 truncate align-bottom" title={r.name}>{r.name}</b><code className="break-all rounded bg-muted px-1.5 py-0.5 text-xs">{r.root}</code>
        </div>
        <ConfirmButton className={cn('ml-auto min-w-9 flex-none max-[839px]:min-w-11', CONTROL, DANGER)} label={<Trash2 className="size-4" aria-hidden />} aria-label={`Remove root ${r.name}`} title={last ? 'Remove root (last folder: removes the Reports server)' : 'Remove root'} variant="destructive"
          disabled={busy(e)}
          onConfirm={() => (last ? e.remove.mutate(rootsRemove(s.id, e.roots)) : e.patch.mutate(rootsPatch(s.id, e.roots, e.roots.filter((x) => x !== r))))} />
      </div>
      {r.refused !== undefined ? <div className={`mt-2 ${WARN}`}>{r.refused}</div> : <Folders s={s} r={r} e={e} />}
    </div>
  );
}

const quote = (a: string) => (a.includes(' ') ? `'${a}'` : a); // the parser's own way to keep a space inside one token
/** What a command line runs: spaces between words do not count. */
const argvOf = (text: string) => { const p = parseCommand(text); return p.ok ? JSON.stringify(p.argv) : text; };

/** One tool: what it is, Test, Change folders (reports) or Edit and Remove (your own), and whether it is used at all. */
export function ServerRow({ s, customAllowed, isNew }: { s: McpServerView; customAllowed: boolean; isNew?: boolean }) {
  const patch = usePatchMcpServer();
  const add = usePatchMcpServerInline();
  const back = usePatchMcpServerInline(); // the on/off Undo's own, silent: a refused one is told once, with Try again
  const chat = useFeatureSwitch();
  const test = useTestMcpServer();
  const remove = useRemoveMcpServer();
  const [editing, setEditing] = useState(false);
  const [folders, setFolders] = useState(false); // Change folders is open
  const [why, setWhy] = useState(false);
  const initial = s.argv?.map(quote).join(' ') ?? '';
  const [command, setCommand] = useState(initial);
  const [start, setStart] = useState(initial); // the command as it was when Edit opened
  const [tried, setTried] = useState(false); // Save was asked for with a command that cannot run
  const commandBox = useRef<HTMLInputElement>(null);
  const locked = s.kind === 'custom' && !customAllowed; // custom servers are off on this server
  const t = s.test;
  const testing = test.isPending;
  const n = t?.tools.length ?? 0;
  const [chip, tone] = !s.enabled || locked ? ['Off', 'bg-muted text-muted-foreground'] : testing ? ['Testing…', 'bg-mid-soft text-mid'] : !t ? ['Not tested', 'bg-muted text-muted-foreground'] : !t.ok ? ['Not starting', 'bg-mid-soft text-mid'] : [`Connected · ${plural(n, 'tool')}`, 'bg-hi-soft text-hi'];
  const reports = s.kind === 'reports';
  const roots = s.roots ?? [];
  const edits = { patch, add, remove, roots };
  const wait = busy(edits) || back.isPending;
  const refused = roots.filter((r) => r.refused !== undefined);
  const empty = roots.filter((r) => r.refused === undefined && r.include.length === 0);
  // Filled from the row as Edit opens: it may have changed in another tab since the row was drawn.
  const openEdit = () => { setStart(initial); setCommand(initial); setTried(false); setEditing(true); };
  const closeEdit = () => setEditing(false);
  const saveCommand = () => patch.mutateAsync({ id: s.id, command }).then(() => { setEditing(false); return true; }, () => false); // the hook says why
  const save = () => {
    if (parseCommand(command).ok) return saveCommand();
    setTried(true);
    return wrongField(() => commandBox.current);
  };
  useUnsaved(editing && argvOf(command) !== argvOf(start), { name: 'Tool command', busy: patch.isPending, save, discard: closeEdit });
  const flip = () => {
    const on = !s.enabled;
    patch.mutateAsync({ id: s.id, enabled: on }).then(() => undoable(`Use ${s.name}`, `tool-${s.id}`, () => back.mutateAsync({ id: s.id, enabled: !on })), () => undefined); // the hook's own message says it
  };
  return (
    <li className="border-b py-3 text-sm" aria-label={s.name}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-56 wrap-anywhere">
          <p className="flex flex-wrap items-center gap-2"><b>{s.name}</b>{isNew && <span className="rounded-full bg-new-soft px-2 py-0.5 text-xs font-semibold text-new">New</span>}<span role="status" className={`rounded-full px-2 py-0.5 text-xs ${tone}`}>{chip}</span></p>
          {reports
            ? <p className="text-muted-foreground"><span>Your engineering reports in {roots.length === 1 ? roots[0].root : `${roots.length} folders`}, read-only.</span> {REDACTION}</p>
            : <p className="text-muted-foreground">Runs <code className="rounded bg-muted px-1.5 py-0.5 text-xs break-all">{initial}</code></p>}
          {isNew && s.enabled && !locked && (
            <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
              <span>{s.features.includes('chat') ? 'The chat uses it from now on.' : 'New. Off for the chat until you switch it on.'}</span>
              <Toggle id={`new-chat-${s.id}`} on={s.features.includes('chat')} label={`${s.name} in the chat`} disabled={wait || chat.pending} onFlip={() => chat.flip(s, 'chat', `Chat may use ${s.name}`, `new-chat-${s.id}`)} />
            </p>
          )}
          {!s.enabled && <p className="text-muted-foreground">Off: not offered to any feature, nothing is started.</p>}
          {locked && <p className="text-mid">{FLAG_OFF}</p>}
          {!reports && <p className="text-muted-foreground">The app does not check what a custom server reads or sends. Leave it on only if you trust it.</p>}
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <Act busy={testing || locked} onClick={() => test.mutate(s.id)}>{testing ? 'Testing…' : 'Test'}</Act>
          {reports ? <Act aria-expanded={folders} onClick={() => setFolders((o) => !o)}>Change folders</Act> : (
            <>
              <Act busy={locked || testing} onClick={openEdit}>Edit</Act>
              <ConfirmButton className={cn(CONTROL, DANGER)} label="Remove" variant="destructive" onConfirm={() => remove.mutate(rootsRemove(s.id))} disabled={wait} />
            </>
          )}
          <Toggle id={`tool-${s.id}`} on={s.enabled} label={`Use ${s.name}`} disabled={wait || locked} onFlip={flip} />
        </div>
      </div>
      {s.enabled && t?.ok && !testing && (
        <>
          <div className="my-1 flex flex-wrap gap-1">{t.tools.map((x) => <code key={x} className="rounded bg-muted px-1.5 py-0.5 text-xs">{x}</code>)}</div>
          <p className="text-muted-foreground">Started and answered in {(t.ms / 1000).toFixed(1)} s. Tested {ago(t.at)}.</p>
        </>
      )}
      {/* A refused folder is said once, below, with its name. */}
      {s.enabled && t && !t.ok && !testing && !(t.refused && refused.length > 0) && <StartFailed tail={t.tail} refused={t.refused} hint={reports ? 'Check the report folders, then test.' : undefined} />}
      {!folders && refused.length > 0 && (
        <div className={`mt-2 ${WARN}`}>
          {refused.length === 1 ? `One folder cannot be read: ${refused[0].name}.` : `${refused.length} folders cannot be read: ${refused.map((r) => r.name).join(', ')}.`}{' '}
          <Button variant="link" className="h-auto min-h-6 p-0 text-mid underline" aria-expanded={why} onClick={() => setWhy((w) => !w)}>{why ? 'Hide' : 'See why'}</Button>
          {why && refused.map((r) => <p key={r.root}>{r.refused}</p>)}
        </div>
      )}
      {!folders && empty.length > 0 && <div className={`mt-2 ${WARN}`}>No folder ticked{roots.length > 1 ? ` in ${empty.map((r) => r.name).join(', ')}` : ''}: features that use Reports will find nothing{roots.length > 1 ? ' there' : ''}.</div>}
      {/* Hidden, not removed: a path being typed stays. */}
      {reports && (
        <div hidden={!folders}>
          {roots.map((r) => <RootSection key={r.root} s={s} r={r} e={edits} />)}
          <AddRoot s={s} add={add} busy={wait} onShow={() => setFolders(true)} />
          <Collapsible className="mt-1">
            <CollapsibleTrigger className="min-h-9 text-sm text-muted-foreground max-[839px]:min-h-11">Command</CollapsibleTrigger>
            <CollapsibleContent><code className="block rounded bg-muted px-2 py-1 text-xs break-all">{initial}</code></CollapsibleContent>
          </Collapsible>
          <ConfirmButton className={cn('mt-1', CONTROL, DANGER)} label="Remove" variant="destructive" onConfirm={() => remove.mutate(rootsRemove(s.id))} disabled={wait} />
        </div>
      )}
      {editing && (
        <div className="mt-2 grid gap-2 rounded-lg border p-4">
          <CommandField value={command} onChange={setCommand} tried={tried} inputRef={commandBox} />
          <div className="flex gap-2">
            <Act busy={!parseCommand(command).ok || wait || testing} onClick={() => void saveCommand()}>Save</Act>
            <Act variant="ghost" onClick={closeEdit}>Cancel</Act>
          </div>
        </div>
      )}
    </li>
  );
}
