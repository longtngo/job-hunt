import { useId, useState } from 'react';
import type { McpServerView } from '@jh/shared';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { inputRefused } from '@/api/client';
import { rootsPatch, useAiProbe, type usePatchMcpServerInline } from '@/api/hooks';
import { useUnsaved, wrongField } from '@/features/profile/leave';
import { Act, BOX, CONTROL } from '@/features/profile/SettingRow';
import { cn } from '@/lib/utils';
import { AddFailed, describedBy, ProbeProblem, probeFailed, probeFolderBad } from './AddServer';
import { defaultTicked, FolderPicker } from './FolderPicker';

/** "+ Add context folder": a path, Find folders, the picker, Add folder. The patch is its own silent one: Add folder waits for any other edit (`busy`) and the rest wait for it; its failure shows under the form. */
export function AddRoot({ s, add, busy, onShow }: { s: McpServerView; add: ReturnType<typeof usePatchMcpServerInline>; busy: boolean; /** Opens the part this sits in, which may be closed. */ onShow: () => void }) {
  const [tried, setTried] = useState(false); // Save was asked for before the folders were listed
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState('');
  const [checked, setChecked] = useState(''); // the path the folder list was read for: Find folders commits it
  const [picked, setPicked] = useState<string[] | null>(null);
  const probe = useAiProbe(checked || null);
  const id = useId();
  const close = () => { setOpen(false); setPath(''); setChecked(''); setPicked(null); setTried(false); add.reset(); };
  const folders = probe.data?.folders;
  const ticked = picked ?? (folders ?? []).filter((f) => defaultTicked(f.name)).map((f) => f.name);
  const name = probe.data?.name ?? ''; // the server's name for the folder: the basename of its real path, whatever was typed
  const dup = (s.roots ?? []).some((r) => r.name === name);
  const find = () => { if (!path.trim() || probe.isFetching) return; setPicked(null); if (path.trim() === checked) void probe.refetch(); else setChecked(path.trim()); };
  const refused = inputRefused(probe.error) ? probe.error.message : null; // 400: the server says why this folder is not allowed
  const why = !!checked && (!!refused || (folders ? dup : probeFailed(probe))); // the error element below is on screen: the field points at it
  const bad = !!checked && (!!refused || (folders ? dup : probeFolderBad(probe))); // and is marked invalid only when the folder itself is the problem
  const addId = add.error ? `${id}-add` : undefined; // a failed add's error is on screen
  const ready = !!folders && !refused && !dup && !busy && path.trim() === checked;
  const body = () => rootsPatch(s.id, s.roots ?? [], [...(s.roots ?? []), { root: checked, include: ticked }]);
  const save = () => {
    if (ready) return add.mutateAsync(body()).then(() => { close(); return true; }, () => false);
    setTried(true);
    onShow();
    return wrongField(() => document.getElementById(id));
  };
  useUnsaved(!!path.trim(), { name: 'Context folder', busy: add.isPending, save, discard: close });
  const unread = tried && !!path.trim() && (!checked || path.trim() !== checked);
  if (!open) return <Act className="mt-2" onClick={() => setOpen(true)}>+ Add context folder</Act>;
  return (
    <div className="mt-3 grid gap-3 rounded-lg border p-3">
      <div className="grid gap-1.5">
        <Label htmlFor={id}>Context folder</Label>
        <div className="flex flex-wrap gap-2">
          <Input autoFocus id={id} className={cn('font-mono', CONTROL, BOX)} value={path} aria-invalid={bad || inputRefused(add.error) || undefined} aria-describedby={describedBy(why && `${id}-why`, addId, unread && `${id}-first`)} onChange={(e) => { setPath(e.target.value); if (add.isError) add.reset(); }} onKeyDown={(e) => { if (e.key === 'Enter') find(); }} />
          <Act busy={!path.trim() || probe.isFetching} onClick={find}>Find folders</Act>
        </div>
      </div>
      {unread && <p id={`${id}-first`} role="alert" className="text-sm text-destructive">Press Find folders first.</p>}
      {!checked ? <p className="text-sm text-muted-foreground">Type the folder's full path, then Find folders. Its folders are listed here.</p>
        : refused ? <div id={`${id}-why`} role="alert" className="text-sm text-lo">{refused}</div>
        : !folders ? <ProbeProblem probe={probe} id={`${id}-why`} hint="Check the folder path, then Find folders again." />
        : dup ? <div id={`${id}-why`} role="alert" className="text-sm text-lo">Another context folder is already named {name}.</div>
        : (
          <>
            <p className="text-sm text-muted-foreground">It will be listed as {name}/… in what the AI sees.</p>
            <FolderPicker folders={folders} ticked={ticked} onChange={setPicked} />
          </>
        )}
      {add.error && <AddFailed folders e={add.error} id={addId} hint="Check the folder path, then Find folders and Add folder again." />}
      <div className="flex gap-2">
        {folders && !refused && (
          <Act busy={!ready} onClick={() => add.mutate(body(), { onSuccess: close })}>Add folder</Act>
        )}
        <Act variant="ghost" onClick={close}>Cancel</Act>
      </div>
    </div>
  );
}
