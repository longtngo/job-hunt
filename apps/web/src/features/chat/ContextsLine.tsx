import { useState, type ReactNode } from 'react';
import { BookOpen, Briefcase, Folder, Gauge, Globe, History, Plus, StickyNote, TriangleAlert, User, Wrench, type LucideIcon } from 'lucide-react';
import type { ChatData, ChatSource, JobDetail } from '@jh/shared';
import { plural, shortDateYear } from '@/lib/format';

const WHY = { off: 'Off in Settings → Chat and AI tools.', 'test-failed': 'Its last test failed. Test it in Settings → Chat and AI tools.', 'custom-off': 'Custom servers are turned off on this server.', refused: "A context folder can't be used. Fix it in Settings → Chat and AI tools." } as const;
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

/** The context folders' scope (`name/folder` entries) grouped by root: every root first, in stored order, then any other name in first-seen order; a Map, so a root named `__proto__` or `constructor` is just a name. */
function reportsNote(scope: string[], roots: string[] = []): ReactNode {
  const groups = new Map<string, string[]>(roots.map((r) => [r, []]));
  for (const e of scope) { const [name, ...rest] = e.split('/'); groups.set(name, [...(groups.get(name) ?? []), rest.join('/')]); }
  return <>{`${plural(scope.length, 'folder')} in ${plural(groups.size, 'context folder')}`}{[...groups].map(([name, folders]) => <span key={name} className="block">{`${name} (${folders.length})${folders.length ? `: ${folders.join(', ')}` : ''}`}</span>)}</>;
}

/** "the post, research, your resume and 2 more": the job's own three by name, the rest counted. */
function usesOf(items: number, research: boolean, resume: boolean): string {
  const named = ['the post', ...(research ? ['research'] : []), ...(resume ? ['your resume'] : [])];
  const more = items - named.length;
  return more > 0 ? `${named.join(', ')} and ${more} more` : named.join(' and ');
}

/** What the chat can read, as one collapsed line; open, one line per source and the two ways into Settings. */
export function ContextsLine({ job, resumeFile, sources, earlier, onAdd, onManage }: { job: JobDetail | undefined; resumeFile: string | null; sources: ChatSource[]; earlier: ChatData['earlier']; onAdd: () => void; onManage: () => void }) {
  const [open, setOpen] = useState(wasOpen);
  const facts = job?.companyResearch?.research?.facts.length;
  const items: Parameters<typeof Item>[0][] = [
    { Icon: Briefcase, name: 'Job post', note: job?.title ?? '' },
    ...(job ? [{ Icon: BookOpen, name: 'Company research', note: facts != null ? plural(facts, 'fact') : 'Research not done yet' }] : []),
    ...(job?.score != null ? [{ Icon: Gauge, name: 'Score', note: `${job.score}/10` }] : []),
    ...(resumeFile ? [{ Icon: User, name: 'Your resume', note: resumeFile }] : []),
    ...(job?.notes.trim() ? [{ Icon: StickyNote, name: 'Your notes' }] : []),
    ...(earlier.length ? [{ Icon: History, name: 'Earlier applications', note: earlier.map((e, n) => <span key={n} className="block">{e.title ? `${e.title}, ` : ''}{shortDateYear(e.at)}</span>) }] : []),
    ...sources.map((s) => ({
      Icon: s.key === 'reports' ? Folder : Wrench, name: s.name, kind: s.key === 'reports' ? 'Read-only' : 'MCP server',
      note: s.why ? WHY[s.why] : s.key === 'reports' ? reportsNote(s.scope, s.roots) : s.scope.join(', '),
    })),
    { Icon: Globe, name: 'Web search', note: 'Used when the post and research do not answer' },
  ];
  const link = 'text-left underline-offset-2 hover:underline pointer-coarse:min-h-11';
  // A context folder the chat cannot read: said here, not only in the folded list.
  const broken = sources.find((s) => s.key === 'reports' && (s.why === 'refused' || s.why === 'test-failed'));
  return (
    <div className="flex shrink-0 flex-col border-b px-4 py-1 [@media(height<360px)]:hidden">
      {broken && (
        <p className="flex items-start gap-1.5 py-1 text-[12.5px] text-mid">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>Your context folders cannot be read, so answers leave them out. <button type="button" className="underline underline-offset-2 pointer-coarse:-my-3 pointer-coarse:py-3" onClick={onManage}>Fix it</button></span>
        </p>
      )}
      <button type="button" aria-expanded={open} onClick={() => { remember(!open); setOpen(!open); }} className="max-w-full self-start rounded-sm py-1 text-left text-[12.5px] text-muted-foreground hover:underline pointer-coarse:min-h-[44px] [@media(height<480px)]:py-0">
        Uses {usesOf(items.length, facts != null, !!resumeFile)}
      </button>
      {open && (
        <div className="my-0.5 max-h-[30dvh] self-stretch overflow-y-auto rounded-[10px] border bg-card px-1.5 pt-1 pb-1.5">
          {items.map((i, n) => <Item key={n} {...i} />)}
          {!sources.some((s) => s.key === 'reports') && <div className="p-1 text-[12.5px] text-mid">Your context folders are not used here. Switch on Chat for Context folders in Settings → Chat and AI tools.</div>}
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 border-t px-1 pt-1.5 text-[12.5px]">
            <button type="button" className={`${link} inline-flex items-center gap-1`} onClick={onAdd}><Plus className="size-3" aria-hidden /> Add a source…</button>
            <button type="button" className={link} onClick={onManage}>Manage in Settings → Chat and AI tools</button>
          </div>
        </div>
      )}
    </div>
  );
}
