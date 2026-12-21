import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { TOOL_CALLS_MAX, TOOL_CALLS_MIN } from '@jh/shared';
import { inputRefused } from '@/api/client';
import { Input } from '@/components/ui/input';
import { useAiTools, useApplyEnabled, useProfile, usePutProfile } from '@/api/hooks';
import { AddServer } from './AddServer';
import { FeatureGrid } from './FeatureGrid';
import { ServerRow } from './ServerRow';

/** Saves when the field is committed (blur, or Enter), never per keystroke; the server checks 1-50 and its 400 shows here. Same shape as the Apply page's keep-open field. */
function ToolCalls({ saved }: { saved: number }) {
  const put = usePutProfile();
  const [draft, setDraft] = useState<string | null>(null); // what you typed, until it saves
  const commit = () => {
    if (draft === null) return;
    if (Number(draft) === saved) return setDraft(null); // saved is 1-50, so a blank (0) is never equal
    put.mutate({ toolCalls: Number(draft) }, { onSuccess: () => setDraft(null) });
  };
  const bad = put.isError && draft !== null;
  return (
    <section className="mb-4 grid gap-2 rounded-xl border bg-card p-4">
      <h3 className="text-base font-semibold"><label htmlFor="tool-calls">Most tool calls per answer</label></h3>
      <Input id="tool-calls" type="number" min={TOOL_CALLS_MIN} max={TOOL_CALLS_MAX} className="w-20 max-sm:h-10" aria-invalid={(bad && inputRefused(put.error)) || undefined} aria-describedby={bad ? 'tool-calls-note tool-calls-err' : 'tool-calls-note'}
        value={draft ?? String(saved)} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      <p id="tool-calls-note" className="text-xs text-muted-foreground">More calls can find better material, but each answer takes longer and costs more.</p>
      {bad && <p id="tool-calls-err" role="alert" className="text-sm text-destructive">{put.error.message.replace(/^toolCalls: /, '')}</p>}
    </section>
  );
}

/** `openAdd`: open the add form when this page shows (the Side chat's "Add a source…"); `onOpened` tells the caller it did. */
export function AiToolsPage({ openAdd, onOpened }: { openAdd?: boolean; onOpened?: () => void }) {
  const { data, isError } = useAiTools();
  const applyOn = useApplyEnabled();
  const { data: profile } = useProfile();
  const [adding, setAdding] = useState(false);
  const [addedId, setAddedId] = useState<number | null>(null); // the server just added: highlighted until it is ticked for the Side chat
  const ready = !!data;
  useEffect(() => { if (openAdd && ready) { setAdding(true); onOpened?.(); } }, [openAdd, ready, onOpened]);
  if (isError && !data) return <div className="p-4 text-sm">Couldn't load your AI tools.</div>;
  if (!data) return <div className="p-4"><Skeleton className="h-40 w-full" /></div>;
  const justAdded = data.servers.find((s) => s.id === addedId && !s.features.includes('chat')); // added, not yet ticked for the Side chat
  return (
    <>
      <h2 className="text-lg font-semibold">AI tools</h2>
      <p className="mb-3 text-sm text-muted-foreground">MCP servers the AI can call while it works for you. They run on this machine.</p>
      <section className="mb-4 rounded-xl border bg-card p-4">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h3 className="text-base font-semibold">MCP servers</h3>
          <Button variant="outline" disabled={adding} onClick={() => setAdding(true)}>Add server</Button>
        </div>
        {data.servers.map((s) => <ServerRow key={s.id} s={s} customAllowed={data.customAllowed} highlight={s === justAdded} />)}
        {adding && <AddServer data={data} onAdded={(s) => setAddedId(s.id)} onClose={() => setAdding(false)} />}
        {data.servers.length === 0 && !adding && (
          <div className="rounded-lg bg-muted px-4 py-6 text-center text-sm text-muted-foreground">
            <div className="text-base font-medium text-foreground">No MCP servers yet</div>
            {applyOn && 'Add Reports so essay drafts can draw on your own engineering reports.'}
          </div>
        )}
      </section>
      {profile && <ToolCalls saved={profile.toolCalls} />}
      <FeatureGrid servers={data.servers} customAllowed={data.customAllowed} added={justAdded} />
    </>
  );
}
