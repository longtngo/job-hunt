import { useId, useState } from 'react';
import type { McpServerView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, inputRefused } from '@/api/client';
import { rootsPatch, useAiProbe, type usePatchMcpServerInline } from '@/api/hooks';
import { AddFailed, describedBy, ProbeProblem, probeFailed, probeFolderBad } from './AddServer';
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
  const refused = inputRefused(probe.error) ? probe.error.message : null; // 400: the server says why this folder is not allowed
  const why = !!checked && (!!refused || (folders ? dup : probeFailed(probe))); // the error element below is on screen: the field points at it
  const bad = !!checked && (!!refused || (folders ? dup : probeFolderBad(probe))); // and is marked invalid only when the folder itself is the problem
  const addId = add.error ? `${id}-add` : undefined; // a failed add's error is on screen
  return (
    <div className="mt-3 grid gap-3 rounded-lg border p-3">
      <div className="grid gap-1.5">
        <Label htmlFor={id}>Report folder</Label>
        <div className="flex gap-2">
          <Input id={id} className="font-mono" value={path} aria-invalid={bad || inputRefused(add.error) || undefined} aria-describedby={describedBy(why && `${id}-why`, addId)} onChange={(e) => { setPath(e.target.value); if (add.isError) add.reset(); }} onKeyDown={(e) => { if (e.key === 'Enter') find(); }} />
          <Button variant="outline" disabled={!path.trim() || probe.isFetching} onClick={find}>Find folders</Button>
        </div>
      </div>
      {!checked ? <p className="text-sm text-muted-foreground">Type the folder's full path, then Find folders. Its folders are listed here.</p>
        : refused ? <div id={`${id}-why`} role="alert" className="text-sm text-lo">{refused}</div>
        : !folders ? <ProbeProblem probe={probe} id={`${id}-why`} hint="Check the folder path, then Find folders again." />
        : dup ? <div id={`${id}-why`} role="alert" className="text-sm text-lo">Another report folder is already named {name}.</div>
        : (
          <>
            <p className="text-sm text-muted-foreground">It will be listed as {name}/… in what the AI sees.</p>
            <FolderPicker folders={folders} ticked={ticked} onChange={setPicked} />
          </>
        )}
      {add.error && <AddFailed e={add.error} id={addId} hint="Check the folder path, then Find folders and Add folder again." />}
      <div className="flex gap-2">
        {folders && !refused && (
          <Button disabled={dup || busy || path.trim() !== checked} onClick={() => add.mutate(rootsPatch(s.id, s.roots ?? [], [...(s.roots ?? []), { root: checked, include: ticked }]), { onSuccess: close })}>Add folder</Button>
        )}
        <Button variant="ghost" onClick={close}>Cancel</Button>
      </div>
    </div>
  );
}
