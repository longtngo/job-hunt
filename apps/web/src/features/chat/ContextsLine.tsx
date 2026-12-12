import { useState, type ReactNode } from 'react';
import { BookOpen, Briefcase, Folder, Gauge, Globe, Layers, Plus, StickyNote, User, Wrench, type LucideIcon } from 'lucide-react';
import type { ChatSource, JobDetail } from '@jh/shared';
import { plural } from '@/lib/format';

const WHY = { off: 'Off in Settings → AI tools.', 'test-failed': 'Its last test failed. Test it in Settings → AI tools.', 'custom-off': 'Custom servers are turned off on this server.', refused: "A report folder can't be used. Fix it in Settings → AI tools." } as const;
const KEY = 'chat-contexts-open';
const wasOpen = () => { try { return sessionStorage.getItem(KEY) === '1'; } catch { return false; } };
const remember = (o: boolean) => { try { sessionStorage.setItem(KEY, o ? '1' : '0'); } catch { /* the line then opens collapsed each time */ } };

const Item = ({ Icon, name, note, kind }: { Icon: LucideIcon; name: string; note?: ReactNode; kind?: string }) => (
  <div className="flex items-start gap-1.5 px-0.5 py-[3px] text-[12.5px]">
    <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
    <span className="min-w-0 flex-1">
      <b className="font-medium">{name}</b>
      {kind && <span className="ml-1 rounded-full border px-1.5 text-[11px] whitespace-nowrap text-muted-foreground">{kind}</span>}
      {note && <span className="block text-muted-foreground [overflow-wrap:anywhere]">{note}</span>}
    </span>
  </div>
);

/** The reports scope (`name/folder` entries) grouped by report folder: every root first, in stored order, then any other name in first-seen order; a Map, so a root named `__proto__` or `constructor` is just a name. */
function reportsNote(scope: string[], roots: string[] = []): ReactNode {
  const groups = new Map<string, string[]>(roots.map((r) => [r, []]));
  for (const e of scope) { const [name, ...rest] = e.split('/'); groups.set(name, [...(groups.get(name) ?? []), rest.join('/')]); }
  return <>{`${plural(scope.length, 'folder')} in ${plural(groups.size, 'report folder')}`}{[...groups].map(([name, folders]) => <span key={name} className="block">{`${name} (${folders.length})${folders.length ? `: ${folders.join(', ')}` : ''}`}</span>)}</>;
}

/** What the chat can read, as one collapsed line; open, one line per source and the two ways into Settings. */
export function ContextsLine({ job, resumeFile, sources, onAdd, onManage }: { job: JobDetail | undefined; resumeFile: string | null; sources: ChatSource[]; onAdd: () => void; onManage: () => void }) {
  const [open, setOpen] = useState(wasOpen);
  const facts = job?.companyResearch?.research?.facts.length;
  const items: Parameters<typeof Item>[0][] = [
    { Icon: Briefcase, name: 'Job post', note: job?.title ?? '' },
    ...(job ? [{ Icon: BookOpen, name: 'Company research', note: facts != null ? plural(facts, 'fact') : 'Research not done yet' }] : []),
    ...(job?.score != null ? [{ Icon: Gauge, name: 'Score', note: `${job.score}/10` }] : []),
    ...(resumeFile ? [{ Icon: User, name: 'Your resume', note: resumeFile }] : []),
    ...(job?.notes.trim() ? [{ Icon: StickyNote, name: 'Your notes' }] : []),
    ...sources.map((s) => ({
      Icon: s.key === 'reports' ? Folder : Wrench, name: s.name, kind: 'MCP server',
      note: s.why ? WHY[s.why] : s.key === 'reports' ? reportsNote(s.scope, s.roots) : s.scope.join(', '),
    })),
    { Icon: Globe, name: 'Web search', note: 'Used when the post and research do not answer' },
  ];
  const link = 'text-left underline-offset-2 hover:underline';
  return (
    <div className="flex flex-col items-center px-3 pb-1">
      <button type="button" aria-expanded={open} onClick={() => { remember(!open); setOpen(!open); }} className="flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[12.5px] text-muted-foreground hover:bg-muted">
        <span aria-hidden>{open ? '▾' : '▸'}</span><Layers className="size-3.5" aria-hidden /><span>{items.length} contexts available</span>
      </button>
      {open && (
        <div className="my-0.5 self-stretch rounded-[10px] border bg-card px-1.5 pt-1 pb-1.5">
          {items.map((i, n) => <Item key={n} {...i} />)}
          {!sources.some((s) => s.key === 'reports') && <div className="p-1 text-[12.5px] text-mid">Your reports are not used here. Tick Side chat for Reports in Settings → AI tools.</div>}
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 border-t px-1 pt-1.5 text-[12.5px]">
            <button type="button" className={`${link} inline-flex items-center gap-1`} onClick={onAdd}><Plus className="size-3" aria-hidden /> Add a source…</button>
            <button type="button" className={link} onClick={onManage}>Manage in Settings → AI tools</button>
          </div>
        </div>
      )}
    </div>
  );
}
