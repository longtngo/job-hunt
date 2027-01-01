import { useEffect, useRef, useState } from 'react';
import { scoresNotSaved } from '@/features/detail/Sections';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { CheckIcon, MinusIcon, XIcon } from 'lucide-react';
import { toast } from '@/lib/messages';
import { copy, isLinkedinUrl, JOBS_BATCH_MAX, stripTracking, type CreateJobsResult, type JobsData } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/api/client';
import { useCreateJobs, useCreateManual, usePatchJob } from '@/api/hooks';
import { MessageBar } from '@/features/shell/MessageBar';
import { BOX, CONTROL, undoOf } from '@/features/profile/SettingRow';
import { hold, useDrafts } from '@/lib/drafts';
import { jobAndStanding } from '@/lib/folded';
import { plural, shortDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { EMPTY_DRAFT, HandForm, type HandDraft } from './HandForm';
import { placeName } from './where';

/** The caller keeps the typed job (`onDraft` hands it each change) and the pasted links are kept by `useDrafts`, so Escape, a click
 * outside, Cancel or a page change keep both; only adding or saving them lets them go. `draft` is where the form starts: typing renders
 * this dialog, not the caller (the whole list behind it). */
export interface AddJobsDialogProps { onClose: () => void; onOpen: (id: number) => void; onAdded: (id?: number) => void; draft: HandDraft; onDraft: (d: HandDraft) => void; homeCity?: string | null }

type Row = { line: string; badge: string; ok?: boolean; /** The badge is a sentence: it goes under the link, on its own line. */ long?: boolean; note?: string; action?: { name: string; run: () => void } };
type Tab = 'links' | 'hand';
const LINKS = 'add-links';
const HAND = 'add-hand';
// The box on screen, so an Undo that lands while it is open shows there too.
let shown: { links: (v: string) => void; hand: (d: HandDraft) => void } | null = null;
const blank = (d: HandDraft | undefined) => !d || Object.values(d).every((v) => v === '');
/** Where focus goes after an Undo: the field in the open box, else the button that opens it. */
const boxField = (sel: string) => () => {
  const el = document.querySelector<HTMLElement>(`[role="dialog"] ${sel}`) ?? document.querySelector<HTMLElement>('button[aria-label="Add jobs"], button[title="Add jobs"]');
  return el?.closest('[inert]') ? null : el; // under a phone's job page it cannot take focus yet
};
/** A job being taken away closes if it is the open one, by the app's own Back to where it was opened from. */
function leaveJob(id: number) {
  const state = window.history.state as { jh?: { back?: boolean }; beneath?: string } | null;
  const at = new URLSearchParams(window.location.search);
  if (!state?.jh?.back || at.get('job') !== String(id)) return;
  // The job's chat stands on an entry of its own, over the job's: both go.
  window.history.go(at.has('chat') && new URLSearchParams(state.beneath).get('job') === String(id) ? -2 : -1);
}
/** A full stop, unless the words end with their own mark. */
const stop = (s: string) => (/[.?!]$/.test(s) ? s : `${s}.`);

/** A word that is a link: with its https://, or one that only lacks it. */
const LINK = /^https?:\/\/|^www\.[\w-]+\.|^[\w-]+(\.[\w-]+)+\/\S*$/i;

/** Text someone pasted, as the links in it: brackets, quotes and the sentence's own marks around a link are not part of it. Words beside
 * a link are talk; a line with no link is kept whole, as one row, so it is still said to be none. */
function linksIn(text: string): string[] {
  const trim = (u: string) => {
    for (;;) {
      const last = u.at(-1)!, open = last === ')' ? '(' : last === ']' ? '[' : null;
      if (/[.,;:!?'’]/.test(last) || (open && u.split(open).length < u.split(last).length)) u = u.slice(0, -1); else return u;
    }
  };
  return text.split('\n').flatMap((line) => {
    const found = line.split(/\s+/).flatMap((word) => word.match(/https?:\/\/[^\s<>"“”]+/gi)?.map(trim) ?? (LINK.test(word) ? [word] : []));
    return found.length || !line.trim() ? found : [line.trim()];
  });
}

/** A job typed by hand is saved: say so, with an Undo that takes it away and puts the typed text back. */
function saidSaved(qc: QueryClient, kept: Map<string, HandDraft>, keep: (d: HandDraft) => void, id: number, typed: HandDraft) {
  const name = `${typed.company.trim()}, ${typed.title.trim()}`;
  kept.delete(HAND);
  toast(`Saved ${name} to your Inbox.`, { id: `hand-${id}`, undo: undoOf(`${name} is taken out again.`, `Couldn't take it out: ${stop(`${name} stays in your Inbox`)}`, async () => {
    // The job's own unsaved text (a note, a chat question, a new round, a score edit) would go with it, or be saved to a job that is gone.
    if ([`notes:${id}`, `chat:${id}`, `new-${id}`].some((k) => (kept as Map<string, unknown>).has(k)) || scoresNotSaved(qc, id)) throw new Error('It has text you typed that is not saved.');
    const free = blank(kept.get(HAND)); // something typed since wins
    await api('POST', `jobs/${id}/manual/undo`, { notes: typed.notes.trim() || undefined });
    leaveJob(id);
    if (blank(kept.get(HAND))) { hold(kept, HAND, typed); keep(typed); shown?.hand(typed); }
    qc.removeQueries({ queryKey: ['job', id] });
    await Promise.all(['jobs', 'activity'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    return free ? `${name} is taken out again. What you typed is in Add jobs.` : `${name} is taken out again.`;
  }, boxField('[name="company"]')) });
}
const TAB = 'add-tab';
const TAB_LOOK = cn(CONTROL, 'data-active:bg-accent! data-active:shadow-none!');
// The whole screen on a phone.
const FULL = 'max-[840px]:top-0 max-[840px]:left-0 max-[840px]:h-dvh max-[840px]:max-h-dvh max-[840px]:max-w-full max-[840px]:translate-x-0 max-[840px]:translate-y-0 max-[840px]:content-start max-[840px]:rounded-none [@media(height<480px)]:top-0 [@media(height<480px)]:left-0 [@media(height<480px)]:h-dvh [@media(height<480px)]:max-h-dvh [@media(height<480px)]:max-w-full [@media(height<480px)]:translate-x-0 [@media(height<480px)]:translate-y-0 [@media(height<480px)]:content-start [@media(height<480px)]:rounded-none';

export function AddJobsDialog({ onClose, onOpen, onAdded, draft: start, onDraft: keep, homeCity }: AddJobsDialogProps) {
  const qc = useQueryClient();
  const kept = useDrafts<string>();
  const saved = useRef(false);
  // Open on a job already here: it may be drawn before this box has gone, and keeps the focus.
  const goTo = (id: number) => { saved.current = true; onOpen(id); };
  // An answer that lands after the box is gone (the phone's Back) still clears what it used, but moves nobody.
  const open = useRef(true);
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
  const drafts = useDrafts<HandDraft>();
  const [draft, setDraft] = useState(start);
  const onDraft = (d: HandDraft) => { setDraft(d); keep(d); hold(drafts, HAND, d, !blank(d)); };
  const [text, setText] = useState(() => kept.get(LINKS) ?? '');
  useEffect(() => {
    const me = { links: setText, hand: setDraft };
    shown = me;
    return () => { if (shown === me) shown = null; };
  }, []);
  const content = useRef<HTMLDivElement>(null);
  /** The first field of the tab shown. */
  const first = () => content.current?.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"] :is(textarea, input)')?.focus();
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
  // Two links on one line are two links. Sent and listed without tracking parameters, so the API holds less.
  const lines = linksIn(text).map(stripTracking);
  const links = lines.filter((l) => LINK.test(l)); // only these are sent; a line with no link gets its row here
  const tooMany = links.length > JOBS_BATCH_MAX; // the API refuses the whole batch above it
  const jobs = qc.getQueryData<JobsData>(['jobs']);

  // Positive classification of each line from the server's answer; a line the answer does not name gets no row text and no add.
  const rows = (r: CreateJobsResult): Row[] => {
    const seen = new Set<string>();
    const openIt = (id: number) => ({ name: 'Open', run: () => goTo(id) });
    return lines.map((line) => {
      if (!LINK.test(line) || r.invalid.includes(line)) return { line, badge: copy.notAJobLink };
      if (seen.has(line) || (r.repeatedInBatch.includes(line) && !r.new.includes(line) && !r.duplicates.some((d) => d.url === line) && !r.archived.some((a) => a.url === line))) return { line, badge: copy.repeatedAbove };
      seen.add(line);
      const made = r.created.find((c) => c.url === line);
      if (made) return { line, badge: 'Added', ok: true, action: openIt(made.id) };
      const dup = r.duplicates.find((d) => d.url === line);
      if (dup) return { line, badge: dup.post ? copy.folded.already(jobAndStanding(dup.post)) : `Already in ${placeName(jobs, dup)}`, long: !!dup.post, action: openIt(dup.id) };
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
    if (v) hold(kept, LINKS, v); else kept.delete(LINKS);
  };
  const pick = (t: string) => { setTab(t as Tab); kept.set(TAB, t); };
  const check = () => create.mutate({ urls: links, dryRun: true }, { onSuccess: setResult });
  const add = () => {
    if (!result || adding) return;
    const sent = result.new, was = result, all = lines;
    setAdding(true);
    // Not `mutate`'s own callback: that one is dropped when the box goes.
    create.mutateAsync({ urls: sent }).then((r) => {
      const made = new Set(r.created.map((c) => c.url));
      // What was not used stays in the box: lines with no link, links refused, and any sent that did not become a job.
      const left = all.filter((l) => !LINK.test(l) || was.invalid.includes(l) || r.invalid.includes(l)).join('\n');
      if (left) hold(kept, LINKS, left); else kept.delete(LINKS);
      // Lands after the box has gone: news, which waits while the person is busy.
      if (made.size) toast(`Added ${plural(made.size, 'job')}`, { waits: !open.current });
      if (!open.current) return;
      if (sent.every((u) => made.has(u))) return onAdded();
      // Something was not added after all: say each link's outcome, here.
      setResult({ ...was, new: [], created: r.created, duplicates: [...was.duplicates, ...r.duplicates], archived: [...was.archived, ...r.archived], invalid: [...was.invalid, ...r.invalid] });
      setAdded(true);
    }, () => undefined).finally(() => setAdding(false)); // a refusal is said by the app's own message; the links stay
  };
  const n = result?.new.length ?? 0;
  const clearLinks = () => {
    const was = text;
    edit('');
    first();
    toast('Cleared the links', { id: 'add-cleared', undo: undoOf('Brought back the links', "Couldn't bring back the links.",
      async () => { if (!kept.get(LINKS)) { hold(kept, LINKS, was); shown?.links(was); } }, boxField('textarea')) });
  };
  const clearHand = () => {
    const was = draft;
    onDraft(EMPTY_DRAFT);
    first();
    toast('Cleared what you typed', { id: 'add-cleared', undo: undoOf('Brought back what you typed', "Couldn't bring back what you typed.",
      async () => { if (blank(drafts.get(HAND))) { hold(drafts, HAND, was); keep(was); shown?.hand(was); } }, boxField('[name="company"]')) });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      {/* After a save App focuses the new row; Radix would otherwise hand focus back to Add jobs once it closes. */}
      <DialogContent ref={content} showCloseButton={false} onOpenAutoFocus={(e) => { e.preventDefault(); first(); }} className={cn('sm:max-w-[35rem]', FULL)} onCloseAutoFocus={(e) => { if (saved.current) e.preventDefault(); }}>
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">Add jobs</DialogTitle>
        </DialogHeader>
        {/* The dialog's own X is 28 px: too small to tap. */}
        <DialogClose asChild>
          <Button variant="ghost" aria-label="Close" title="Close" className="absolute top-2 right-2 size-9 max-[840px]:size-11 [@media(height<480px)]:size-11"><XIcon aria-hidden /></Button>
        </DialogClose>
        <Tabs value={tab} onValueChange={pick} className="gap-3">
          <TabsList className="w-full border bg-transparent group-data-horizontal/tabs:h-auto">
            <TabsTrigger value="links" className={TAB_LOOK} disabled={busy}>Paste links</TabsTrigger>
            <TabsTrigger value="hand" className={TAB_LOOK} disabled={adding}>Type it in</TabsTrigger>
          </TabsList>
          <TabsContent value="links" className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="add-links">Job links, one on each line</Label>
              <Textarea id="add-links" rows={5} className={cn('max-h-48 break-all', BOX)} aria-describedby="add-links-h" disabled={create.isPending} value={text} onChange={(e) => edit(e.target.value)} />
              <p id="add-links-h" className="text-muted-foreground">{lines.length && !links.length ? 'No link found in this text.' : 'Each new job is read, researched and scored, then shows up in your Inbox.'}</p>
            </div>
            {tooMany && <p role="alert" className="text-destructive">{copy.tooManyLinks(links.length)}</p>}
            {result && (
              <ul aria-label="What each link is" className="grid max-h-60 grid-cols-[minmax(0,1fr)] gap-1.5 overflow-auto">
                {/* minmax(0,1fr): a grid track is otherwise as wide as the longest link, pushing each badge out of the dialog. */}
                {rows(result).map((r, i) => {
                  const act = r.action && <Button variant="outline" className={CONTROL} disabled={patch.isPending} onClick={r.action.run}>{r.action.name}</Button>;
                  return (
                    <li key={i} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      {r.ok ? <CheckIcon aria-hidden className="size-4 shrink-0 text-hi" /> : <MinusIcon aria-hidden className="size-4 shrink-0 text-mid" />}
                      {/* A phone-wide row wraps rather than squeeze the link under 10rem: the link keeps the first line and the rest moves below together. */}
                      <span className={cn('min-w-0 grow truncate', r.long ? 'basis-0' : 'basis-[min(10rem,60%)] sm:basis-0')} title={r.line}>{r.line}</span>
                      {r.long ? <>{act}<span className="basis-full wrap-anywhere text-muted-foreground">{r.badge}</span></> : (
                        <span className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1">
                          <span className="min-w-0 wrap-anywhere text-muted-foreground">{r.badge}</span>
                          {r.note && <span className="text-xs text-muted-foreground">{r.note}</span>}
                          {act}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              {text && <Button variant="ghost" className={cn(CONTROL, 'mr-auto')} disabled={adding || create.isPending} onClick={clearLinks}>Clear</Button>}
              <Button variant="outline" className={CONTROL} disabled={adding} onClick={onClose}>{added ? 'Close' : 'Cancel'}</Button>
              {added ? null : result
                ? <Button className={CONTROL} onClick={add} disabled={!n || create.isPending}>{adding ? 'Adding...' : n ? `Add ${plural(n, 'new job')}` : 'Nothing new to add'}</Button>
                : <Button className={CONTROL} onClick={check} disabled={!links.length || tooMany || create.isPending}>Check {plural(links.length, 'link')}</Button>}
            </div>
          </TabsContent>
          <TabsContent value="hand" className="grid gap-3">
            <p className="text-muted-foreground">For a job with no link, or one you want on the board as is. Only the first two are needed. Nothing is read, researched or scored.</p>
            <HandForm create={manual} draft={draft} onDraft={onDraft} homeCity={homeCity} onOpen={goTo} onCancel={onClose} onClear={blank(draft) ? undefined : clearHand}
              onAdded={(id) => {
                saidSaved(qc, drafts, keep, id, draft);
                if (!open.current) { keep(EMPTY_DRAFT); return; }
                saved.current = true; onAdded(id);
              }} />
          </TabsContent>
        </Tabs>
        {/* The app's message bar is behind this box: its Undo (of a Clear) has to be pressed from here. */}
        <div className="sticky bottom-0 empty:hidden"><MessageBar /></div>
      </DialogContent>
    </Dialog>
  );
}
