import { useRef, useState } from 'react';
import { SEARCH_EVERY, type SearchView } from '@jh/shared';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useDeleteSearch, useSaveSearch } from '@/api/hooks';
import { useDraft, useDrafts, useSave } from '@/lib/drafts';
import { useMounted } from '@/lib/use-mounted';
import { cn } from '@/lib/utils';
import { addSites } from './job-sites';
import { heading } from './RunView';
import { SiteSuggestions } from './SiteSuggestions';

/** How often, in the words the page shows; null is Off. */
const EVERY_LABEL: Record<(typeof SEARCH_EVERY)[number], string> = { 12: 'Every 12 hours', 24: 'Once a day', 72: 'Every 3 days', 168: 'Once a week' };
export const everyLabel = (h: number | null) => (h == null ? 'Off' : (EVERY_LABEL[h as keyof typeof EVERY_LABEL] ?? `Every ${h} hours`));
export const RUNS_NOTE = 'Searches run only while the app is open. A run missed while it is closed runs once at start.';

export const draftKey = (id: number | null) => `search:${id ?? 'new'}`;
/** Where the id of the search just made waits, for a New form reopened while its save was out. */
export const MADE = 'search:made';

const Field = ({ id, label, hint, error, children, after }: { id: string; label: string; hint?: string; error?: string; children: React.ReactNode; after?: React.ReactNode }) => (
  <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-1.5">
    <Label htmlFor={id}>{label}</Label>
    {children}
    {hint && <p id={`${id}-h`} className="text-xs text-muted-foreground">{hint}</p>}
    {error && <p id={`${id}-m`} role="alert" className="text-xs text-destructive">{error}</p>}
    {after}
  </div>
);

export interface SearchFormProps {
  /** null: a new search. */
  search: SearchView | null;
  compact: boolean;
  /** `kept`: what had been typed and is now dropped, for its Undo. */
  onCancel: (kept: unknown) => void;
  onDeleted: (id: number, name: string) => void;
  /** A new search was made and more was typed after its save was sent: that text now waits as an edit of it. */
  onMade: (id: number) => void;
  /** A save or delete has landed with this form still shown (this view's own, or an earlier one's). */
  onClosed: () => void;
}

export function SearchForm({ search, compact, onCancel, onDeleted, onMade, onClosed }: SearchFormProps) {
  const id = search?.id ?? null;
  const key = draftKey(id);
  const drafts = useDrafts<unknown>();
  // What is typed is kept by search until it is saved or cancelled.
  const { value: f, set } = useDraft(key, { name: search?.name ?? '', queries: search?.queries ?? '', sites: search?.sites ?? '', every: String(search ? (search.everyHours ?? 'off') : 24), cap: String(search?.cap ?? 15) });
  const flow = useSave(key, onClosed);
  const mounted = useMounted();
  const [full, setFull] = useState(false);
  const [errs, setErrs] = useState<{ name?: string; cap?: string }>({});
  const [confirm, setConfirm] = useState(false);
  const save = useSaveSearch();
  const del = useDeleteSearch();
  const deleteRef = useRef<HTMLButtonElement>(null);
  const keep = () => { setConfirm(false); deleteRef.current?.focus(); };
  const text = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => { if (k === 'sites') setFull(false); set(k, e.target.value); };
  const add = (domains: string[]) => { const r = addSites(f.sites, domains); set('sites', r.sites); setFull(r.full); };
  // A refusal that lands after the form has gone is still said.
  const said = (what: string) => (e: Error) => { if (!mounted.current) toast.error(`${what} ${e.message}`); throw e; };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const name = f.name.trim();
    // The API's SearchInput refuses the same; checked here so the message is in the user's words and nothing is sent.
    const cap = /^\d+$/.test(f.cap.trim()) ? Number(f.cap) : NaN;
    const bad = { ...(!name && { name: 'Give the search a name.' }), ...(!(cap >= 1 && cap <= 25) && { cap: 'Pick 1 to 25.' }) };
    setErrs(bad);
    if (bad.name || bad.cap) {
      document.getElementById(bad.name ? 'search-name' : 'search-cap')?.focus();
      return;
    }
    const everyHours = f.every === 'off' ? null : (Number(f.every) as (typeof SEARCH_EVERY)[number]);
    let made = 0;
    flow.save(
      () => save.mutateAsync({ id, input: { name, queries: f.queries, sites: f.sites, everyHours, cap } }).then((s) => { made = s.id; if (id === null) drafts.set(MADE, s.id); toast('Search saved'); }, said(`The search "${name}" was not saved.`)),
      () => undefined,
      undefined,
      // A second Save of the New form would make a second search: what was typed since is the made one's.
      id === null ? (rest) => { drafts.delete(key); drafts.set(draftKey(made), rest); onMade(made); } : undefined,
    );
  };
  const remove = () => {
    if (id === null || flow.busy) return;
    const name = search?.name ?? '';
    // Deleted is deleted, whatever was typed meanwhile.
    const gone = () => { drafts.delete(key); onDeleted(id, name); };
    flow.save(() => del.mutateAsync(id).catch(said(`The search "${name}" was not deleted.`)), gone, undefined, gone);
  };

  const h = compact ? 'h-11' : 'h-9';
  const box = compact ? 'text-base md:text-base' : '';
  const error = save.error ?? del.error;
  return (
    <form onSubmit={submit} className="mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] content-start gap-4 p-4 md:px-8 md:py-6" noValidate>
      <h2 data-land="page" tabIndex={-1} className={heading}>{search ? 'Edit search' : 'New search'}</h2>
      <Field id="search-name" label="Name" error={errs.name}>
        <Input id="search-name" className={cn(h, box)} autoFocus={!search && !compact} value={f.name} onChange={text('name')} maxLength={80} aria-invalid={!!errs.name || undefined} aria-describedby={errs.name ? 'search-name-m' : undefined} />
      </Field>
      <Field id="search-queries" label="What to search for, one on each line" hint="Leave empty to use the titles and locations in your profile.">
        <Textarea id="search-queries" className={box} rows={3} value={f.queries} onChange={text('queries')} maxLength={2000} aria-describedby="search-queries-h" />
      </Field>
      <Field id="search-sites" label="Sites, one on each line" hint="Leave empty to search the whole web." after={<SiteSuggestions compact={compact} queries={f.queries} sites={f.sites} full={full} onAdd={add} />}>
        <Textarea id="search-sites" className={box} rows={3} value={f.sites} onChange={text('sites')} maxLength={1000} aria-describedby="search-sites-h" />
      </Field>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-4 border-t pt-4">
        <Field id="search-every" label="How often">
          <select id="search-every" value={f.every} onChange={text('every')} className={cn('w-full min-w-0 rounded-lg border border-input bg-background px-2', h, compact ? 'text-base' : 'text-sm')}>
            <option value="off">Off</option>
            {SEARCH_EVERY.map((x) => <option key={x} value={x}>{EVERY_LABEL[x]}</option>)}
          </select>
        </Field>
        <Field id="search-cap" label="Most new jobs in one run" hint="1 to 25. The rest wait for the next run." error={errs.cap}>
          <Input id="search-cap" type="number" min={1} max={25} className={cn('w-24', h, box)} value={f.cap} onChange={text('cap')} aria-invalid={!!errs.cap || undefined} aria-describedby={errs.cap ? 'search-cap-h search-cap-m' : 'search-cap-h'} />
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">Each run: about $0.70 to search, plus about $0.80 for each job it adds. {RUNS_NOTE}</p>
      {confirm && search && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-lo-soft px-3 py-2 text-sm" onKeyDown={(e) => { if (e.key === 'Escape') keep(); }}>
          <span id="delete-search-question" className="min-w-0 flex-1 basis-48">Delete this search? Its run history goes too. Jobs it added stay.</span>
          <Button type="button" variant="destructive" disabled={flow.busy} className={cn(h, 'bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive dark:text-black dark:hover:bg-destructive/90')} onClick={remove}>Delete</Button>
          <Button type="button" variant="outline" className={h} autoFocus aria-describedby="delete-search-question" onClick={keep}>Keep it</Button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" className={h} disabled={flow.busy}>Save search</Button>
        <Button type="button" variant="outline" className={h} onClick={() => { const kept = drafts.get(key); flow.drop(); onCancel(kept); }}>Cancel</Button>
        <span className="flex-1" />
        {search && <Button ref={deleteRef} type="button" variant="ghost" className={cn('text-destructive', h)} onClick={() => setConfirm(true)}>Delete search...</Button>}
      </div>
    </form>
  );
}
