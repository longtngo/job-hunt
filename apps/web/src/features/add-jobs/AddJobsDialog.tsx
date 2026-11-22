import { useState } from 'react';
import { copy, isLinkedinUrl, type CreateJobsResult } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useCreateJobs, usePatchJob } from '@/api/hooks';
import { statusLabel } from '@/features/shared/MetaLine';
import { plural, shortDate } from '@/lib/format';

export interface AddJobsDialogProps { onClose: () => void; onOpen: (id: number) => void; onAdded: () => void }

type Row = { line: string; badge: string; note?: string; action?: { name: string; run: () => void } };

export function AddJobsDialog({ onClose, onOpen, onAdded }: AddJobsDialogProps) {
  const [text, setText] = useState('');
  const [result, setResult] = useState<CreateJobsResult | null>(null);
  const [restored, setRestored] = useState<number[]>([]);
  const create = useCreateJobs();
  const patch = usePatchJob();
  const lines = text.split(/\s+/).filter(Boolean); // any whitespace: two links on one line are two links

  // Positive classification of each line from the server's answer; a line the answer does not name gets no row text and no add.
  const rows = (r: CreateJobsResult): Row[] => {
    const seen = new Set<string>();
    return lines.map((line) => {
      if (r.invalid.includes(line)) return { line, badge: copy.notAJobLink };
      if (seen.has(line) || (r.repeatedInBatch.includes(line) && !r.new.includes(line) && !r.duplicates.some((d) => d.url === line) && !r.archived.some((a) => a.url === line))) return { line, badge: copy.repeatedAbove };
      seen.add(line);
      const dup = r.duplicates.find((d) => d.url === line);
      if (dup) return { line, badge: `Already on board (${statusLabel(dup.status).toLowerCase()})`, action: { name: 'Open', run: () => onOpen(dup.id) } };
      const arc = r.archived.find((a) => a.url === line);
      if (arc) {
        if (restored.includes(arc.id)) return { line, badge: 'Restored' };
        return { line, badge: `Archived ${shortDate(arc.archivedAt)}`, action: { name: 'Restore', run: () => patch.mutate({ id: arc.id, archived: false }, { onSuccess: () => setRestored((x) => [...x, arc.id]) }) } };
      }
      if (r.new.includes(line)) return { line, badge: 'New', note: isLinkedinUrl(line) ? copy.linkedinReadNote : undefined };
      return { line, badge: 'Not checked' };
    });
  };

  const edit = (v: string) => { setText(v); setResult(null); };
  const check = () => create.mutate({ urls: lines, dryRun: true }, { onSuccess: setResult });
  const add = () => result && create.mutate({ urls: result.new }, { onSuccess: onAdded });
  const n = result?.new.length ?? 0;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add jobs</DialogTitle>
          <DialogDescription>Paste links, one per line or separated by spaces. New links land in your Inbox while they are read, researched and scored.</DialogDescription>
        </DialogHeader>
        <Textarea rows={6} className="max-h-48" aria-label="Job links" disabled={create.isPending} value={text} onChange={(e) => edit(e.target.value)} />
        {result && (
          <ul className="grid max-h-60 grid-cols-[minmax(0,1fr)] gap-1.5 overflow-auto text-sm">
            {/* minmax(0,1fr): a grid track is otherwise as wide as the longest link, pushing each badge out of the dialog. */}
            {rows(result).map((r, i) => (
              <li key={i} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                {/* A phone-wide row wraps rather than squeeze the link under 12rem: the link keeps the first line and the badge, note and button move below together. */}
                <span className="min-w-0 grow basis-48 truncate sm:basis-0" title={r.line}>{r.line}</span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="rounded-full bg-muted px-2 py-px text-xs">{r.badge}</span>
                  {r.note && <span className="text-xs text-muted-foreground">{r.note}</span>}
                  {r.action && <Button size="sm" variant="outline" disabled={patch.isPending} onClick={r.action.run}>{r.action.name}</Button>}
                </span>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          {result
            ? <Button onClick={add} disabled={!n || create.isPending}>Add {plural(n, 'new job')}</Button>
            : <Button onClick={check} disabled={!lines.length || create.isPending}>Check {plural(lines.length, 'link')}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
