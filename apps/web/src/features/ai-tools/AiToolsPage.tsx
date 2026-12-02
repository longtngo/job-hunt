import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAiTools } from '@/api/hooks';
import { AddServer } from './AddServer';
import { FeatureGrid } from './FeatureGrid';
import { ServerRow } from './ServerRow';

export function AiToolsPage() {
  const { data, isError } = useAiTools();
  const [adding, setAdding] = useState(false);
  if (isError && !data) return <div className="p-4 text-sm">Couldn't load your AI tools.</div>;
  if (!data) return <div className="p-4"><Skeleton className="h-40 w-full" /></div>;
  return (
    <>
      <h2 className="text-lg font-semibold">AI tools</h2>
      <p className="mb-3 text-sm text-muted-foreground">MCP servers the AI can call while it works for you. They run on this machine.</p>
      <section className="mb-4 rounded-xl border bg-card p-4">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h3 className="text-base font-semibold">MCP servers</h3>
          <Button variant="outline" disabled={adding} onClick={() => setAdding(true)}>Add server</Button>
        </div>
        {data.servers.map((s) => <ServerRow key={s.id} s={s} customAllowed={data.customAllowed} />)}
        {adding && <AddServer data={data} onClose={() => setAdding(false)} />}
        {data.servers.length === 0 && !adding && (
          <div className="rounded-lg bg-muted px-4 py-6 text-center text-sm text-muted-foreground">
            <div className="text-base font-medium text-foreground">No MCP servers yet</div>
            Add Reports so essay drafts can draw on your own engineering reports.
          </div>
        )}
      </section>
      {data.servers.length > 0 && <FeatureGrid servers={data.servers} customAllowed={data.customAllowed} />}
    </>
  );
}
