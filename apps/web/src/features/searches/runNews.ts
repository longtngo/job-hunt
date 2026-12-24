import type { QueryClient } from '@tanstack/react-query';
import type { SearchesData, SearchView } from '@jh/shared';
import { toast } from '@/lib/messages';
import { plural } from '@/lib/format';

const watched = new WeakSet<QueryClient>();
const byId = (d: unknown) => new Map((Array.isArray((d as SearchesData | undefined)?.searches) ? (d as SearchesData).searches : []).map((s) => [s.id, s]));
const ended = (b: SearchView, s: SearchView) => !s.running && !!s.last && s.last.state !== 'running' && (b.running || b.last?.at !== s.last.at || b.last?.state !== s.last.state);

/** Says once, good or bad, that a run ended. It listens to the search list itself, so it still speaks after the person has left the page.
 * ponytail: it starts at the first visit of Searches, so a scheduled run that ends before any visit says nothing; upgrade path: the app
 * calls it at start. */
export function watchRuns(qc: QueryClient) {
  if (watched.has(qc)) return;
  watched.add(qc);
  let before = byId(qc.getQueryData(['searches']));
  qc.getQueryCache().subscribe((e) => {
    if (e.type !== 'updated' || e.action.type !== 'success' || e.query.queryKey.length !== 1 || e.query.queryKey[0] !== 'searches') return;
    const now = byId(e.query.state.data);
    for (const s of now.values()) {
      const b = before.get(s.id);
      if (!b || !ended(b, s) || !s.last) continue;
      const id = `search-run-${s.id}-${s.last.at}`;
      // Background news: it waits while a menu, a dialog or a text box is in use.
      if (s.last.state === 'failed') toast.error(`The search "${s.name}" failed.`, { id, waits: true });
      else toast(`The search "${s.name}" finished. ${s.last.added ? plural(s.last.added, 'new job') : 'Nothing new'}.`, { id, waits: true });
    }
    before = now;
  });
}
