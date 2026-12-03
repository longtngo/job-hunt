import { useState } from 'react';
import { parseCommand, type McpServerView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useAiProbe, usePatchMcpServer, useRemoveMcpServer, useTestMcpServer } from '@/api/hooks';
import { ago, fileCount, plural } from '@/lib/format';
import { CommandField, FLAG_OFF, ProbeProblem, StartFailed } from './AddServer';
import { filesIn, FolderPicker, REDACTION } from './FolderPicker';

/** Reports only: the folders it may read. The folder list comes from a probe of its root; a tick patches `include`. */
function Folders({ s }: { s: McpServerView }) {
  const [open, setOpen] = useState(false);
  const include = s.include ?? [];
  const none = include.length === 0;
  const shown = open || none;
  const probe = useAiProbe(s.root ?? null, shown); // nothing is started until the part is open
  const patch = usePatchMcpServer();
  const listed = probe.data?.folders ?? s.folders; // a fresh probe replaces the stored list
  const folders = probe.data ? probe.data.folders : s.folders; // and a failed one shows why, not the old list
  const files = listed && filesIn(listed, include);
  return (
    <Collapsible open={shown} onOpenChange={setOpen} className="mt-2">
      <CollapsibleTrigger className="text-left text-sm font-medium">Folders it may read · {none ? 'none ticked' : `${plural(include.length, 'folder')}${files === undefined ? '' : `, ${fileCount(files)}`}`}</CollapsibleTrigger>
      <CollapsibleContent className="mt-2 grid gap-2">
        {none && <div className="rounded-lg bg-mid-soft px-3 py-2 text-sm text-mid">No folder ticked: features that use Reports will find nothing.</div>}
        {folders ? <FolderPicker folders={folders} ticked={include} disabled={patch.isPending} onChange={(names) => patch.mutate({ id: s.id, include: names })} />
          : <ProbeProblem probe={probe} />}
        <p className="text-sm text-muted-foreground">{REDACTION}</p>
      </CollapsibleContent>
    </Collapsible>
  );
}

const quote = (a: string) => (a.includes(' ') ? `'${a}'` : a); // the parser's own way to keep a space inside one token

export function ServerRow({ s, customAllowed, highlight }: { s: McpServerView; customAllowed: boolean; highlight?: boolean }) {
  const patch = usePatchMcpServer();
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
  const shownCommand = s.argv?.join(' ');
  return (
    <div className={`flex gap-3 border-t py-3 ${highlight ? 'bg-mid-soft' : ''}`}>
      <button type="button" role="switch" aria-checked={s.enabled} aria-label={s.name} aria-disabled={patch.isPending || locked || undefined} onClick={() => { if (!patch.isPending && !locked) patch.mutate({ id: s.id, enabled: !s.enabled }); }}
        className="relative mt-0.5 h-[22px] w-10 flex-none rounded-full bg-input transition-colors after:absolute after:left-[3px] after:top-[3px] after:size-4 after:rounded-full after:bg-white after:transition-[left] aria-checked:bg-primary aria-checked:after:left-[21px] aria-disabled:opacity-50" />
      <div className="min-w-0 grow">
        <div className="flex flex-wrap items-center gap-2"><b>{s.name}</b><span role="status" className={`rounded-full px-2 py-0.5 text-xs ${tone}`}>{chip}</span></div>
        <p className="text-sm text-muted-foreground">{reports ? `Your engineering reports in ${s.root}, read-only.` : 'Custom MCP server.'}</p>
        {!reports && <code className="my-1 block break-all rounded bg-muted px-2 py-1 text-xs">{shownCommand}</code>}
        {s.enabled && t?.ok && !testing && (
          <>
            <div className="my-1 flex flex-wrap gap-1">{t.tools.map((x) => <code key={x} className="rounded bg-muted px-1.5 py-0.5 text-xs">{x}</code>)}</div>
            <p className="text-sm text-muted-foreground">Started and answered in {(t.ms / 1000).toFixed(1)} s. Tested {ago(t.at)}.</p>
          </>
        )}
        {s.enabled && t && !t.ok && !testing && <StartFailed tail={t.tail} />}
        {!s.enabled && <p className="text-sm text-muted-foreground">Off: not offered to any feature, nothing is started.</p>}
        {locked && <p className="text-sm text-lo">{FLAG_OFF}</p>}
        {!reports && <p className="text-sm text-muted-foreground">The app does not check what a custom server reads or sends. Tick it below only if you trust it.</p>}
        {reports && <Folders s={s} />}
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
              <Button size="sm" disabled={!parseCommand(command).ok || patch.isPending || testing} onClick={() => patch.mutate({ id: s.id, command }, { onSuccess: () => setEditing(false) })}>Save</Button>
              <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setCommand(initial); }}>Cancel</Button>
            </div>
          </div>
        )}
        <div className="mt-2 flex gap-2">
          <Button size="sm" variant="outline" disabled={testing || locked} onClick={() => test.mutate(s.id)}>{testing ? 'Testing…' : 'Test'}</Button>
          {!reports && <Button size="sm" variant="outline" disabled={locked || testing} onClick={() => setEditing(true)}>Edit</Button>}
          <Button size="sm" variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate(s.id)}>Remove</Button>
        </div>
      </div>
    </div>
  );
}
