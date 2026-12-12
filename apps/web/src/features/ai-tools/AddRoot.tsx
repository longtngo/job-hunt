import { useId, useState } from 'react';
import type { McpServerView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError } from '@/api/client';
import { rootsPatch, useAiProbe, type usePatchMcpServerInline } from '@/api/hooks';
import { AddFailed, ProbeProblem, probeFailed } from './AddServer';
import { defaultTicked, FolderPicker } from './FolderPicker';

/** "+ Add report folder": a path, Find folders, the picker, Add folder. The patch is its own silent one: Add folder waits for any other edit (`busy`) and the rest wait for it; its failure shows under the form. */
export function AddRoot({ s, add, busy }: { s: McpServerView; add: ReturnType<typeof usePatchMcpServerInline>; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState('');
  const [checked, setChecked] = useState(''); // the path the folder list was read for: Find folders commits it
  const [picked, setPicked] = useState<string[] | null>(null);
  const probe = useAiProbe(checked || null);
  const id = useId();
  const close = () => { setOpen(false); setPath(''); setChecked(''); setPicked(null); add.reset(); };
  if (!open) return <Button className="mt-2" size="sm" variant="outline" onClick={() => setOpen(true)}>+ Add report folder</Button>;
  const folders = probe.data?.folders;
  const ticked = picked ?? (folders ?? []).filter((f) => defaultTicked(f.name)).map((f) => f.name);
  const name = probe.data?.name ?? ''; // the server's name for the folder: the basename of its real path, whatever was typed
  const dup = (s.roots ?? []).some((r) => r.name === name);
  const find = () => { if (!path.trim() || probe.isFetching) return; setPicked(null); if (path.trim() === checked) void probe.refetch(); else setChecked(path.trim()); };
  const refused = probe.error instanceof ApiError && probe.error.status === 400 ? probe.error.message : null; // 400: the server says why this folder is not allowed
  const why = !!checked && (!!refused || (folders ? dup : probeFailed(probe))); // the error element below is on screen: the field points at it
  return (
    <div className="mt-3 grid gap-3 rounded-lg border p-3">
      <div className="grid gap-1.5">
        <Label htmlFor={id}>Report folder</Label>
        <div className="flex gap-2">
          <Input id={id} className="font-mono" value={path} aria-invalid={why || undefined} aria-describedby={why ? `${id}-why` : undefined} onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') find(); }} />
          <Button variant="outline" disabled={!path.trim() || probe.isFetching} onClick={find}>Find folders</Button>
        </div>
      </div>
      {!checked ? <p className="text-sm text-muted-foreground">Type the folder's full path, then Find folders. Its folders are listed here.</p>
        : refused ? <div id={`${id}-why`} role="alert" className="text-sm text-lo">{refused}</div>
        : !folders ? <ProbeProblem probe={probe} id={`${id}-why`} />
        : dup ? <div id={`${id}-why`} role="alert" className="text-sm text-lo">Another report folder is already named {name}.</div>
        : (
          <>
            <p className="text-sm text-muted-foreground">It will be listed as {name}/… in what the AI sees.</p>
            <FolderPicker folders={folders} ticked={ticked} onChange={setPicked} />
          </>
        )}
      {add.error && <AddFailed e={add.error} />}
      <div className="flex gap-2">
        {folders && !refused && (
          <Button disabled={dup || busy || path.trim() !== checked} onClick={() => add.mutate(rootsPatch(s.id, s.roots ?? [], [...(s.roots ?? []), { root: checked, include: ticked }]), { onSuccess: close })}>Add folder</Button>
        )}
        <Button variant="ghost" onClick={close}>Cancel</Button>
      </div>
    </div>
  );
}
