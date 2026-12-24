import { useQueryClient } from '@tanstack/react-query';
import type { McpFeature, McpServerView } from '@jh/shared';
import { MCP_FEATURES } from '@jh/shared';
import { useApplyEnabled, usePatchMcpServer, type AiToolsData } from '@/api/hooks';
import { Section, SettingRow, Toggle, undoable } from '@/features/profile/SettingRow';

/** Which parts of the app may use which tool: a switch per pair. A press sends the tool's whole `features` list; its Undo changes only
 * that pair, in the list as it is by then. */
export function FeatureGrid({ servers, customAllowed }: { servers: McpServerView[]; customAllowed: boolean }) {
  const patch = usePatchMcpServer();
  const qc = useQueryClient();
  const applyOn = useApplyEnabled(); // Essay drafts exist only for Apply for me
  const features = MCP_FEATURES.filter((f) => f.id !== 'essay' || applyOn);
  const withFeature = (list: McpFeature[], f: McpFeature, on: boolean) => (on ? [...list.filter((x) => x !== f), f] : list.filter((x) => x !== f));
  const flip = (s: McpServerView, f: McpFeature, label: string) => {
    const on = !s.features.includes(f);
    patch.mutateAsync({ id: s.id, features: withFeature(s.features, f, on) }).then(() => undoable(label, `use-${f}-${s.id}`, () => {
      const now = qc.getQueryData<AiToolsData>(['ai-tools'])?.servers.find((x) => x.id === s.id) ?? s;
      return patch.mutateAsync({ id: s.id, features: withFeature(now.features, f, !on) });
    }), () => undefined); // the hook's own message says it
  };
  const toggle = (s: McpServerView, f: (typeof MCP_FEATURES)[number]) => {
    const label = `${f.label} may use ${s.name}`;
    const off = !s.enabled || (s.kind === 'custom' && !customAllowed) || patch.isPending;
    return <Toggle id={`use-${f.id}-${s.id}`} on={s.features.includes(f.id)} label={label} disabled={off} onFlip={() => flip(s, f.id, label)} />;
  };
  return (
    <Section title="Which parts of the app may use it" hint="A part only sees the tools switched on for it.">
      {servers.length === 0 ? <p className="text-sm text-muted-foreground">Add a tool above to switch it on here.</p> : features.map((f) => (servers.length === 1
        ? <SettingRow key={f.id} id={`use-${f.id}-${servers[0].id}`} label={f.label} hint={f.description} width="w-auto">{toggle(servers[0], f)}</SettingRow>
        : (
          <div key={f.id} role="group" aria-label={f.label} className="pt-2 text-sm">
            <b>{f.label}</b><p className="text-muted-foreground">{f.description}</p>
            {servers.map((s) => <SettingRow key={s.id} id={`use-${f.id}-${s.id}`} label={s.name} width="w-auto">{toggle(s, f)}</SettingRow>)}
          </div>
        )))}
      {servers.filter((s) => !s.enabled).map((s) => <p key={s.id} className="mt-2 text-sm text-muted-foreground">{s.name} is off, so its switches are kept but not used.</p>)}
    </Section>
  );
}
