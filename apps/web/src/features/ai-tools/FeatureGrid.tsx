import { useQueryClient } from '@tanstack/react-query';
import type { McpFeature, McpServerView } from '@jh/shared';
import { foldersOnly, MCP_FEATURES } from '@jh/shared';
import { usePatchMcpServer, usePatchMcpServerInline, type AiToolsData } from '@/api/hooks';
import { Section, SettingRow, Toggle, undoable } from '@/features/profile/SettingRow';

const withFeature = (list: McpFeature[], f: McpFeature, on: boolean) => (on ? [...list.filter((x) => x !== f), f] : list.filter((x) => x !== f));

/** Switches one feature of one tool: the press sends the tool's whole `features` list; its Undo changes only that pair, in the list as
 * it is by then. `control`: the pressed switch's id. */
export function useFeatureSwitch() {
  const patch = usePatchMcpServer();
  const back = usePatchMcpServerInline(); // the Undo's own, silent: a refused one is told once, with Try again
  const qc = useQueryClient();
  const flip = (s: McpServerView, f: McpFeature, label: string, control: string) => {
    const on = !s.features.includes(f);
    patch.mutateAsync({ id: s.id, features: withFeature(s.features, f, on) }).then(() => undoable(label, control, () => {
      const now = qc.getQueryData<AiToolsData>(['ai-tools'])?.servers.find((x) => x.id === s.id) ?? s;
      return back.mutateAsync({ id: s.id, features: withFeature(now.features, f, !on) });
    }), () => undefined); // the hook's own message says it
  };
  return { flip, pending: patch.isPending || back.isPending };
}

/** Which parts of the app may use which tool: a switch per pair. */
export function FeatureGrid({ servers, customAllowed }: { servers: McpServerView[]; customAllowed: boolean }) {
  const { flip, pending } = useFeatureSwitch();
  const folders = servers.find((s) => s.kind === 'reports');
  // Essays and the resume maker take the context folders only: no switch without them.
  const features = MCP_FEATURES.filter((f) => folders || !foldersOnly(f.id));
  const toggle = (s: McpServerView, f: (typeof MCP_FEATURES)[number]) => {
    const label = `${f.label} may use ${s.name}`;
    const off = !s.enabled || (s.kind === 'custom' && !customAllowed) || pending;
    return <Toggle id={`use-${f.id}-${s.id}`} on={s.features.includes(f.id)} label={label} disabled={off} onFlip={() => flip(s, f.id, label, `use-${f.id}-${s.id}`)} />;
  };
  return (
    <Section title="Which parts of the app may use it" hint="A part only sees the tools switched on for it.">
      {servers.length === 0 ? <p className="text-sm text-muted-foreground">Add a tool above to switch it on here.</p> : features.map((f) => {
        const mine = foldersOnly(f.id) ? [folders!] : servers;
        return mine.length === 1
          ? <SettingRow key={f.id} id={`use-${f.id}-${mine[0].id}`} label={f.label} hint={f.description} width="w-auto">{toggle(mine[0], f)}</SettingRow>
          : (
            <div key={f.id} role="group" aria-label={f.label} className="pt-2 text-sm">
              <b>{f.label}</b><p className="text-muted-foreground">{f.description}</p>
              {mine.map((s) => <SettingRow key={s.id} id={`use-${f.id}-${s.id}`} label={s.name} width="w-auto">{toggle(s, f)}</SettingRow>)}
            </div>
          );
      })}
      {folders && servers.length > 1 && <p className="mt-2 text-sm text-muted-foreground">Essays and the resume maker use context folders only.</p>}
      {servers.filter((s) => !s.enabled).map((s) => <p key={s.id} className="mt-2 text-sm text-muted-foreground">{s.name} is off, so its switches are kept but not used.</p>)}
    </Section>
  );
}
