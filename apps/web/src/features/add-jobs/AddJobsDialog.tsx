import { useRef, useState } from 'react';
import { copy, isLinkedinUrl, JOBS_BATCH_MAX, stripTracking, type CreateJobsResult } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useCreateJobs, useCreateManual, usePatchJob } from '@/api/hooks';
import { statusLabel } from '@/features/shared/MetaLine';
import { plural, shortDate } from '@/lib/format';
import { EMPTY_DRAFT, HandForm, type HandDraft } from './HandForm';

/** The caller keeps the draft (`onDraft` hands it each change) so Esc, an outside click or Open keep what was typed; Cancel and a save drop
 * it. `draft` is where it starts: typing renders this dialog, not the caller (the whole list behind it). */
export interface AddJobsDialogProps { onClose: () => void; onOpen: (id: number) => void; onAdded: (id?: number) => void; draft: HandDraft; onDraft: (d: HandDraft) => void; homeCity?: string | null }

type Row = { line: string; badge: string; note?: string; action?: { name: string; run: () => void } };

export function AddJobsDialog({ onClose, onOpen, onAdded, draft: start, onDraft: keep, homeCity }: AddJobsDialogProps) {
  const saved = useRef(false);
  const [draft, setDraft] = useState(start);
  const onDraft = (d: HandDraft) => { setDraft(d); keep(d); };
  const [text, setText] = useState('');
  const [result, setResult] = useState<CreateJobsResult | null>(null);
  const [restored, setRestored] = useState<number[]>([]);
  const create = useCreateJobs();
  // Held here and not in HandForm: while a job saved by hand is in flight the dialog stays open on its tab, so the answer is handled.
  const manual = useCreateManual();
  const patch = usePatchJob();
  // Any whitespace: two links on one line are two links. Sent and listed without tracking parameters, so the API holds less.
  const lines = text.split(/\s+/).filter(Boolean).map(stripTracking);
  const tooMany = lines.length > JOBS_BATCH_MAX; // the API refuses the whole batch above it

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
  const add = () => result && create.mutate({ urls: result.new }, { onSuccess: () => onAdded() });
  const cancel = () => { onDraft(EMPTY_DRAFT); onClose(); };
  const n = result?.new.length ?? 0;

  return (
    <Dialog open onOpenChange={(o) => !o && !manual.isPending && onClose()}>
      {/* After a save App focuses the new row; Radix would otherwise hand focus back to Add jobs once it closes. */}
      <DialogContent className="sm:max-w-[33.75rem]" onCloseAutoFocus={(e) => { if (saved.current) e.preventDefault(); }}>
        <DialogHeader>
          <DialogTitle>Add jobs</DialogTitle>
        </DialogHeader>
        <Tabs defaultValue={Object.values(draft).every((v) => v === '') ? 'links' : 'hand'}>
          <TabsList className="w-full">
            <TabsTrigger value="links" disabled={manual.isPending}>Paste links</TabsTrigger>
            <TabsTrigger value="hand">Enter by hand</TabsTrigger>
          </TabsList>
          <TabsContent value="links" className="grid gap-4">
            <DialogDescription>Paste links, one per line or separated by spaces. New links land in your Inbox while they are read, researched and scored.</DialogDescription>
            <Textarea rows={6} className="max-h-48" aria-label="Job links" disabled={create.isPending} value={text} onChange={(e) => edit(e.target.value)} />
            {tooMany && <p className="text-sm text-destructive">{copy.tooManyLinks(lines.length)}</p>}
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
              <Button variant="outline" onClick={cancel}>Cancel</Button>
              {result
                ? <Button onClick={add} disabled={!n || create.isPending}>{n ? `Add ${plural(n, 'new job')}` : 'Nothing new to add'}</Button>
                : <Button onClick={check} disabled={!lines.length || tooMany || create.isPending}>Check {plural(lines.length, 'link')}</Button>}
            </DialogFooter>
          </TabsContent>
          <TabsContent value="hand" className="grid gap-4">
            <DialogDescription>For a job with no link, or one you want on the board as is. Nothing is read, researched or scored.</DialogDescription>
            <HandForm create={manual} draft={draft} onDraft={onDraft} homeCity={homeCity} onOpen={onOpen} onCancel={cancel} onAdded={(id) => { saved.current = true; onAdded(id); }} />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
