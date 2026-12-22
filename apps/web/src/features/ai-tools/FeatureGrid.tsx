import { useEffect, useState } from 'react';
import type { McpFeature, McpServerView } from '@jh/shared';
import { MCP_FEATURES } from '@jh/shared';
import { useApplyEnabled, usePatchMcpServer } from '@/api/hooks';

const SAVED_MS = 2500;

/** Features by servers. A tick sends the server's whole `features` list. */
export function FeatureGrid({ servers, customAllowed, added }: { servers: McpServerView[]; customAllowed: boolean; added?: McpServerView }) {
  const patch = usePatchMcpServer();
  const applyOn = useApplyEnabled(); // Essay drafts exist only for Apply for me
  const [saved, setSaved] = useState<McpFeature | null>(null); // the feature whose tick was just saved; clears after a moment or on the next tick
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(null), SAVED_MS);
    return () => clearTimeout(t);
  }, [saved]);
  return (
    <section className="mb-4 rounded-xl border bg-card p-4">
      <h3 className="text-base font-semibold">Which features may use which server</h3>
      <p className="mb-3 text-sm text-muted-foreground">A feature only sees the servers ticked here.</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr><th className="p-2 text-left font-medium">Feature</th>{servers.map((s) => <th key={s.id} className="p-2 text-center font-medium">{s.name}</th>)}</tr></thead>
          <tbody>
            {MCP_FEATURES.filter((f) => f.id !== 'essay' || applyOn).map((f) => (
              <tr key={f.id} className="border-t">
                <td className="p-2">
                  <b>{f.label}</b>{saved === f.id && <span role="status" className="ml-2 text-hi">Saved</span>}
                  <div className="text-muted-foreground">{f.description}</div>
                </td>
                {servers.map((s) => {
                  // aria-disabled, not disabled: a focused box that turns natively disabled (its own save) loses focus in Chromium.
                  const off = !s.enabled || (s.kind === 'custom' && !customAllowed) || patch.isPending;
                  return (
                    <td key={s.id} className="p-2 text-center">
                      <input type="checkbox" className="aria-disabled:opacity-50" aria-label={`${f.label} may use ${s.name}`} checked={s.features.includes(f.id)} aria-disabled={off || undefined}
                        onChange={(e) => { if (off) return; setSaved(null); patch.mutate({ id: s.id, features: e.target.checked ? [...s.features, f.id] : s.features.filter((x) => x !== f.id) }, { onSuccess: () => setSaved(f.id) }); }} />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {servers.length === 0 && <p className="mt-2 text-sm text-muted-foreground">Add a server above to tick it here.</p>}
      {servers.filter((s) => !s.enabled).map((s) => <p key={s.id} className="mt-2 text-sm text-muted-foreground">{s.name} is off, so its ticks are kept but not used.</p>)}
      {added && <div className="mt-3 rounded-lg bg-mid-soft px-3 py-2 text-sm text-mid">{added.name} was added. Tick Side chat to let the side chat use it.</div>}
    </section>
  );
}
