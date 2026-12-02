import type { McpServerView } from '@jh/shared';
import { MCP_FEATURES } from '@jh/shared';
import { usePatchMcpServer } from '@/api/hooks';

/** Features by servers. A tick sends the server's whole `features` list. */
export function FeatureGrid({ servers, customAllowed }: { servers: McpServerView[]; customAllowed: boolean }) {
  const patch = usePatchMcpServer();
  return (
    <section className="mb-4 rounded-xl border bg-card p-4">
      <h3 className="text-base font-semibold">Which features may use which server</h3>
      <p className="mb-3 text-sm text-muted-foreground">A feature only sees the servers ticked here.</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr><th className="p-2 text-left font-medium">Feature</th>{servers.map((s) => <th key={s.id} className="p-2 text-center font-medium">{s.name}</th>)}</tr></thead>
          <tbody>
            {MCP_FEATURES.map((f) => {
              const soon = 'shipped' in f && f.shipped === false;
              return (
                <tr key={f.id} className="border-t">
                  <td className="p-2">
                    <b>{f.label}</b>{soon && <span className="text-muted-foreground"> · Not yet used by the side chat</span>}
                    <div className="text-muted-foreground">{f.description}</div>
                  </td>
                  {servers.map((s) => (
                    <td key={s.id} className="p-2 text-center">
                      <input type="checkbox" aria-label={`${f.label} may use ${s.name}`} checked={s.features.includes(f.id)} disabled={soon || !s.enabled || (s.kind === 'custom' && !customAllowed) || patch.isPending}
                        onChange={(e) => patch.mutate({ id: s.id, features: e.target.checked ? [...s.features, f.id] : s.features.filter((x) => x !== f.id) })} />
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
