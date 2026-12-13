import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { parseCommand, type McpServerView, type ReportsRootView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { rootsPatch, rootsRemove, useAiProbe, usePatchMcpServer, usePatchMcpServerInline, useRemoveMcpServer, useTestMcpServer } from '@/api/hooks';
import { ago, fileCount, plural } from '@/lib/format';
import { CommandField, FLAG_OFF, ProbeProblem, StartFailed } from './AddServer';
import { AddRoot } from './AddRoot';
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
      <CollapsibleTrigger className="text-left text-sm font-medium">Folders it may read · {none ? 'none ticked' : listed ? `${r.include.length} of ${plural(listed.length, 'folder')}, ${fileCount(files ?? 0)}` : `${plural(r.include.length, 'folder')} ticked`}</CollapsibleTrigger>
      <CollapsibleContent className="mt-2 grid gap-2">
        {none && <div className="rounded-lg bg-mid-soft px-3 py-2 text-sm text-mid">{several ? `No folder ticked in ${r.name}: features that use Reports will find nothing there.` : 'No folder ticked: features that use Reports will find nothing.'}</div>}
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
        <ConfirmButton className="ml-auto flex-none" label={<Trash2 className="size-4" aria-hidden />} aria-label={`Remove root ${r.name}`} title={last ? 'Remove root (last folder: removes the Reports server)' : 'Remove root'} variant="destructive"
          disabled={busy(e)}
          onConfirm={() => (last ? e.remove.mutate(rootsRemove(s.id, e.roots)) : e.patch.mutate(rootsPatch(s.id, e.roots, e.roots.filter((x) => x !== r))))} />
      </div>
      {r.refused !== undefined ? <div className="mt-2 rounded-lg bg-lo-soft px-3 py-2 text-sm text-lo">{r.refused}</div> : <Folders s={s} r={r} e={e} />}
    </div>
  );
}

const quote = (a: string) => (a.includes(' ') ? `'${a}'` : a); // the parser's own way to keep a space inside one token

export function ServerRow({ s, customAllowed, highlight }: { s: McpServerView; customAllowed: boolean; highlight?: boolean }) {
  const patch = usePatchMcpServer();
  const add = usePatchMcpServerInline();
  const test = useTestMcpServer();
  const remove = useRemoveMcpServer();
  const [editing, setEditing] = useState(false);
  const initial = s.argv?.map(quote).join(' ') ?? '';
  const [command, setCommand] = useState(initial);
  const locked = s.kind === 'custom' && !customAllowed; // custom servers are off on this server
  const t = s.test;
  const testing = test.isPending;
  const n = t?.tools.length ?? 0;
  const [chip, tone] = !s.enabled || locked ? ['Off', 'bg-muted text-muted-foreground'] : testing ? ['Testing…', 'bg-mid-soft text-mid'] : !t ? ['Not tested', 'bg-muted text-muted-foreground'] : !t.ok ? ['Not starting', 'bg-lo-soft text-lo'] : [`Connected · ${plural(n, 'tool')}`, 'bg-hi-soft text-hi'];
  const reports = s.kind === 'reports';
  const roots = s.roots ?? [];
  const edits = { patch, add, remove, roots };
  const wait = busy(edits);
  const shownCommand = s.argv?.join(' ');
  return (
    <div className={`flex gap-3 border-t py-3 ${highlight ? 'bg-mid-soft' : ''}`}>
      <button type="button" role="switch" aria-checked={s.enabled} aria-label={s.name} aria-disabled={wait || locked || undefined} onClick={() => { if (!wait && !locked) patch.mutate({ id: s.id, enabled: !s.enabled }); }}
        className="relative mt-0.5 h-[22px] w-10 flex-none rounded-full bg-input transition-colors after:absolute after:left-[3px] after:top-[3px] after:size-4 after:rounded-full after:bg-white after:transition-[left] aria-checked:bg-primary aria-checked:after:left-[21px] aria-disabled:opacity-50" />
      <div className="min-w-0 grow">
        <div className="flex flex-wrap items-center gap-2"><b>{s.name}</b><span role="status" className={`rounded-full px-2 py-0.5 text-xs ${tone}`}>{chip}</span></div>
        <p className="text-sm text-muted-foreground">{reports ? `Your engineering reports in ${roots.length === 1 ? roots[0].root : `${roots.length} folders`}, read-only.` : 'Custom MCP server.'}</p>
        {!reports && <code className="my-1 block break-all rounded bg-muted px-2 py-1 text-xs">{shownCommand}</code>}
        {s.enabled && t?.ok && !testing && (
          <>
            <div className="my-1 flex flex-wrap gap-1">{t.tools.map((x) => <code key={x} className="rounded bg-muted px-1.5 py-0.5 text-xs">{x}</code>)}</div>
            <p className="text-sm text-muted-foreground">Started and answered in {(t.ms / 1000).toFixed(1)} s. Tested {ago(t.at)}.</p>
          </>
        )}
        {s.enabled && t && !t.ok && !testing && <StartFailed tail={t.tail} refused={t.refused} refusedRoots={roots.filter((r) => r.refused !== undefined).length} hint={reports ? 'Check the report folders, then Test.' : undefined} />}
        {!s.enabled && <p className="text-sm text-muted-foreground">Off: not offered to any feature, nothing is started.</p>}
        {locked && <p className="text-sm text-lo">{FLAG_OFF}</p>}
        {!reports && <p className="text-sm text-muted-foreground">The app does not check what a custom server reads or sends. Tick it below only if you trust it.</p>}
        {reports && roots.map((r) => <RootSection key={r.root} s={s} r={r} e={edits} />)}
        {reports && <AddRoot s={s} add={add} busy={wait} />}
        {reports && <p className="mt-2 text-sm text-muted-foreground">{REDACTION}</p>}
        {reports && (
          <Collapsible className="mt-1">
            <CollapsibleTrigger className="text-sm text-muted-foreground">Command</CollapsibleTrigger>
            <CollapsibleContent><code className="block break-all rounded bg-muted px-2 py-1 text-xs">{shownCommand}</code></CollapsibleContent>
          </Collapsible>
        )}
        {editing && (
          <div className="mt-2 grid gap-2">
            <CommandField value={command} onChange={setCommand} />
            <div className="flex gap-2">
              <Button size="sm" disabled={!parseCommand(command).ok || wait || testing} onClick={() => patch.mutate({ id: s.id, command }, { onSuccess: () => setEditing(false) })}>Save</Button>
              <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setCommand(initial); }}>Cancel</Button>
            </div>
          </div>
        )}
        <div className="mt-2 flex gap-2">
          <Button size="sm" variant="outline" disabled={testing || locked} onClick={() => test.mutate(s.id)}>{testing ? 'Testing…' : 'Test'}</Button>
          {!reports && <Button size="sm" variant="outline" disabled={locked || testing} onClick={() => setEditing(true)}>Edit</Button>}
          <ConfirmButton label="Remove" variant="destructive" onConfirm={() => remove.mutate(rootsRemove(s.id))} disabled={wait} />
        </div>
      </div>
    </div>
  );
}
