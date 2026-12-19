import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAiTools, useApplyEnabled } from '@/api/hooks';
import { AddServer } from './AddServer';
import { FeatureGrid } from './FeatureGrid';
import { ServerRow } from './ServerRow';

/** `openAdd`: open the add form when this page shows (the Side chat's "Add a source…"); `onOpened` tells the caller it did. */
export function AiToolsPage({ openAdd, onOpened }: { openAdd?: boolean; onOpened?: () => void }) {
  const { data, isError } = useAiTools();
  const applyOn = useApplyEnabled();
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
      <FeatureGrid servers={data.servers} customAllowed={data.customAllowed} added={justAdded} />
    </>
  );
}
