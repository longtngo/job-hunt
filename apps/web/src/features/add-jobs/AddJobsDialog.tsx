import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CheckIcon, MinusIcon, XIcon } from 'lucide-react';
import { toast } from 'sonner';
import { copy, isLinkedinUrl, JOBS_BATCH_MAX, stripTracking, type CreateJobsResult, type JobsData } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useCreateJobs, useCreateManual, usePatchJob } from '@/api/hooks';
import { BOX, CONTROL } from '@/features/profile/SettingRow';
import { useDrafts } from '@/lib/drafts';
import { plural, shortDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { EMPTY_DRAFT, HandForm, type HandDraft } from './HandForm';
import { placeName } from './where';

/** The caller keeps the typed job (`onDraft` hands it each change) and the pasted links are kept by `useDrafts`, so Escape, a click
 * outside, Cancel or a page change keep both; only adding or saving them lets them go. `draft` is where the form starts: typing renders
 * this dialog, not the caller (the whole list behind it). */
export interface AddJobsDialogProps { onClose: () => void; onOpen: (id: number) => void; onAdded: (id?: number) => void; draft: HandDraft; onDraft: (d: HandDraft) => void; homeCity?: string | null }

type Row = { line: string; badge: string; ok?: boolean; note?: string; action?: { name: string; run: () => void } };
type Tab = 'links' | 'hand';
const LINKS = 'add-links';
const TAB = 'add-tab';
const TAB_LOOK = cn(CONTROL, 'data-active:bg-accent! data-active:shadow-none!');
// The whole screen on a phone.
const FULL = 'max-[839px]:top-0 max-[839px]:left-0 max-[839px]:h-dvh max-[839px]:max-h-dvh max-[839px]:max-w-full max-[839px]:translate-x-0 max-[839px]:translate-y-0 max-[839px]:content-start max-[839px]:rounded-none [@media(height<480px)]:top-0 [@media(height<480px)]:left-0 [@media(height<480px)]:h-dvh [@media(height<480px)]:max-h-dvh [@media(height<480px)]:max-w-full [@media(height<480px)]:translate-x-0 [@media(height<480px)]:translate-y-0 [@media(height<480px)]:content-start [@media(height<480px)]:rounded-none';

export function AddJobsDialog({ onClose, onOpen, onAdded, draft: start, onDraft: keep, homeCity }: AddJobsDialogProps) {
  const qc = useQueryClient();
  const kept = useDrafts<string>();
  const saved = useRef(false);
  // An answer that lands after the box is gone (the phone's Back) still clears what it used, but moves nobody.
  const open = useRef(true);
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
  const [draft, setDraft] = useState(start);
  const onDraft = (d: HandDraft) => { setDraft(d); keep(d); };
  const [text, setText] = useState(() => kept.get(LINKS) ?? '');
  const [tab, setTab] = useState<Tab>(() => {
    const typed = Object.values(start).some((v) => v !== '');
    // Both half done: the one used last.
    return typed && kept.get(LINKS) ? (kept.get(TAB) as Tab | undefined) ?? 'hand' : typed ? 'hand' : 'links';
  });
  const [result, setResult] = useState<CreateJobsResult | null>(null);
  const [added, setAdded] = useState(false); // the rows say what adding did, not what a check found
  const [restored, setRestored] = useState<number[]>([]);
  const create = useCreateJobs();
  const [adding, setAdding] = useState(false);
  // Held here and not in HandForm: while a job saved by hand is in flight the dialog stays open on its tab, so the answer is handled.
  const manual = useCreateManual();
  const patch = usePatchJob();
  const busy = adding || manual.isPending;
  // Any whitespace: two links on one line are two links. Sent and listed without tracking parameters, so the API holds less.
  const lines = text.split(/\s+/).filter(Boolean).map(stripTracking);
  const tooMany = lines.length > JOBS_BATCH_MAX; // the API refuses the whole batch above it
  const jobs = qc.getQueryData<JobsData>(['jobs']);

  // Positive classification of each line from the server's answer; a line the answer does not name gets no row text and no add.
  const rows = (r: CreateJobsResult): Row[] => {
    const seen = new Set<string>();
    const openIt = (id: number) => ({ name: 'Open', run: () => onOpen(id) });
    return lines.map((line) => {
      if (r.invalid.includes(line)) return { line, badge: copy.notAJobLink };
      if (seen.has(line) || (r.repeatedInBatch.includes(line) && !r.new.includes(line) && !r.duplicates.some((d) => d.url === line) && !r.archived.some((a) => a.url === line))) return { line, badge: copy.repeatedAbove };
      seen.add(line);
      const made = r.created.find((c) => c.url === line);
      if (made) return { line, badge: 'Added', ok: true, action: openIt(made.id) };
      const dup = r.duplicates.find((d) => d.url === line);
      if (dup) return { line, badge: `Already in ${placeName(jobs, dup)}`, action: openIt(dup.id) };
      const arc = r.archived.find((a) => a.url === line);
      if (arc) {
        if (restored.includes(arc.id)) return { line, badge: 'Restored', ok: true, action: openIt(arc.id) };
        return { line, badge: `Archived ${shortDate(arc.archivedAt)}`, action: { name: 'Restore', run: () => patch.mutate({ id: arc.id, archived: false }, { onSuccess: () => setRestored((x) => [...x, arc.id]) }) } };
      }
      if (r.new.includes(line)) return { line, badge: 'New', ok: true, note: isLinkedinUrl(line) ? copy.linkedinReadNote : undefined };
      return { line, badge: 'Not checked' };
    });
  };

  const edit = (v: string) => {
    setText(v); setResult(null); setAdded(false);
    if (v) kept.set(LINKS, v); else kept.delete(LINKS);
  };
  const pick = (t: string) => { setTab(t as Tab); kept.set(TAB, t); };
  const check = () => create.mutate({ urls: lines, dryRun: true }, { onSuccess: setResult });
  const add = () => {
    if (!result || adding) return;
    const sent = result.new, was = result;
    setAdding(true);
    // Not `mutate`'s own callback: that one is dropped when the box goes.
    create.mutateAsync({ urls: sent }).then((r) => {
      const made = new Set(r.created.map((c) => c.url));
      // What was not used stays in the box: links refused, and any sent that did not become a job.
      const left = [...was.invalid, ...r.invalid].join('\n');
      if (left) kept.set(LINKS, left); else kept.delete(LINKS);
      if (made.size) toast(`Added ${plural(made.size, 'job')}`);
      if (!open.current) return;
      if (sent.every((u) => made.has(u))) return onAdded();
      // Something was not added after all: say each link's outcome, here.
      setResult({ ...was, new: [], created: r.created, duplicates: [...was.duplicates, ...r.duplicates], archived: [...was.archived, ...r.archived], invalid: [...was.invalid, ...r.invalid] });
      setAdded(true);
    }, () => undefined).finally(() => setAdding(false)); // a refusal is said by the app's own message; the links stay
  };
  const n = result?.new.length ?? 0;

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      {/* After a save App focuses the new row; Radix would otherwise hand focus back to Add jobs once it closes. */}
      <DialogContent showCloseButton={false} className={cn('sm:max-w-[35rem]', FULL)} onCloseAutoFocus={(e) => { if (saved.current) e.preventDefault(); }}>
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">Add jobs</DialogTitle>
        </DialogHeader>
        {/* The dialog's own X is 28 px: too small to tap. */}
        <DialogClose asChild>
          <Button variant="ghost" aria-label="Close" title="Close" className="absolute top-2 right-2 size-9 max-[839px]:size-11 [@media(height<480px)]:size-11"><XIcon aria-hidden /></Button>
        </DialogClose>
        <Tabs value={tab} onValueChange={pick} className="gap-3">
          <TabsList className="w-full border bg-transparent group-data-horizontal/tabs:h-auto">
            <TabsTrigger value="links" className={TAB_LOOK} disabled={busy}>Paste links</TabsTrigger>
            <TabsTrigger value="hand" className={TAB_LOOK} disabled={adding}>Type it in</TabsTrigger>
          </TabsList>
          <TabsContent value="links" className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="add-links">Job links</Label>
              <Textarea id="add-links" rows={5} className={cn('max-h-48 break-all', BOX)} aria-describedby="add-links-h" disabled={create.isPending} value={text} onChange={(e) => edit(e.target.value)} />
              <p id="add-links-h" className="text-muted-foreground">One on each line, or separated by spaces. Each new job is read, researched and scored, then shows up in your Inbox.</p>
            </div>
            {tooMany && <p role="alert" className="text-destructive">{copy.tooManyLinks(lines.length)}</p>}
            {result && (
              <ul aria-label="What each link is" className="grid max-h-60 grid-cols-[minmax(0,1fr)] gap-1.5 overflow-auto">
                {/* minmax(0,1fr): a grid track is otherwise as wide as the longest link, pushing each badge out of the dialog. */}
                {rows(result).map((r, i) => (
                  <li key={i} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    {r.ok ? <CheckIcon aria-hidden className="size-4 shrink-0 text-hi" /> : <MinusIcon aria-hidden className="size-4 shrink-0 text-mid" />}
                    {/* A phone-wide row wraps rather than squeeze the link under 10rem: the link keeps the first line and the rest moves below together. */}
                    <span className="min-w-0 grow basis-[min(10rem,60%)] truncate sm:basis-0" title={r.line}>{r.line}</span>
                    <span className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1">
                      <span className="text-muted-foreground">{r.badge}</span>
                      {r.note && <span className="text-xs text-muted-foreground">{r.note}</span>}
                      {r.action && <Button variant="outline" className={CONTROL} disabled={patch.isPending} onClick={r.action.run}>{r.action.name}</Button>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <Button variant="outline" className={CONTROL} disabled={adding} onClick={onClose}>{added ? 'Close' : 'Cancel'}</Button>
              {added ? null : result
                ? <Button className={CONTROL} onClick={add} disabled={!n || create.isPending}>{adding ? 'Adding...' : n ? `Add ${plural(n, 'new job')}` : 'Nothing new to add'}</Button>
                : <Button className={CONTROL} onClick={check} disabled={!lines.length || tooMany || create.isPending}>Check {plural(lines.length, 'link')}</Button>}
            </div>
          </TabsContent>
          <TabsContent value="hand" className="grid gap-3">
            <p className="text-muted-foreground">For a job with no link, or one you want on the board as is. Only the first two are needed. Nothing is read, researched or scored.</p>
            <HandForm create={manual} draft={draft} onDraft={onDraft} homeCity={homeCity} onOpen={onOpen} onCancel={onClose}
              onAdded={(id) => {
                if (!open.current) { keep(EMPTY_DRAFT); toast('Saved the job you typed'); return; }
                saved.current = true; onAdded(id);
              }} />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
