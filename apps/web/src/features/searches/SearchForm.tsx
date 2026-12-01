import { useRef, useState } from 'react';
import { SEARCH_EVERY, type SearchView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useDeleteSearch, useSaveSearch } from '@/api/hooks';
import { addSites } from './job-sites';
import { SiteSuggestions } from './SiteSuggestions';

/** How often, in the words the page shows; null is Off. */
const EVERY_LABEL: Record<(typeof SEARCH_EVERY)[number], string> = { 12: 'Every 12 hours', 24: 'Daily', 72: 'Every 3 days', 168: 'Weekly' };
export const everyLabel = (h: number | null) => (h == null ? 'Off' : (EVERY_LABEL[h as keyof typeof EVERY_LABEL] ?? `Every ${h} hours`));

const Field = ({ id, label, hint, error, children, after }: { id: string; label: string; hint?: string; error?: string; children: React.ReactNode; after?: React.ReactNode }) => (
  <div className="grid content-start gap-1.5">
    <Label htmlFor={id}>{label}</Label>
    {children}
    {(error ?? hint) && <p id={`${id}-m`} className={error ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>{error ?? hint}</p>}
    {after}
  </div>
);

/** A new search (`search` null) or the setup of a saved one, with Delete search (the list's refetch then drops it from the page, then `onDeleted`). */
export function SearchForm({ search, onSaved, onCancel, onDeleted }: { search: SearchView | null; onSaved: (id: number) => void; onCancel: () => void; onDeleted?: () => void }) {
  const [f, setF] = useState({ name: search?.name ?? '', queries: search?.queries ?? '', sites: search?.sites ?? '', every: String(search ? (search.everyHours ?? 'off') : 24), cap: String(search?.cap ?? 15) });
  const [full, setFull] = useState(false);
  const [errs, setErrs] = useState<{ name?: string; cap?: string }>({});
  const [confirm, setConfirm] = useState(false);
  const save = useSaveSearch();
  const del = useDeleteSearch();
  const deleteRef = useRef<HTMLButtonElement>(null);
  const keep = () => { setConfirm(false); deleteRef.current?.focus(); };
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => { if (k === 'sites') setFull(false); setF({ ...f, [k]: e.target.value }); };
  const add = (domains: string[]) => { const r = addSites(f.sites, domains); setF({ ...f, sites: r.sites }); setFull(r.full); };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (save.isPending) return;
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
    save.mutate({ id: search?.id ?? null, input: { name, queries: f.queries, sites: f.sites, everyHours, cap } }, { onSuccess: (s) => onSaved(s.id) });
  };

  const error = save.error ?? del.error;
  return (
    <div className="@container/sf">
    <div className="grid items-start gap-4 @3xl/sf:grid-cols-[minmax(0,1fr)_300px]">
    <form onSubmit={submit} className="@container grid gap-3.5" noValidate>
      <Field id="search-name" label="Name" error={errs.name}>
        <Input id="search-name" autoFocus={!search} value={f.name} onChange={set('name')} maxLength={80} placeholder="Remote TypeScript roles" aria-invalid={!!errs.name || undefined} aria-describedby={errs.name ? 'search-name-m' : undefined} />
      </Field>
      <Field id="search-queries" label="Searches" hint="One per line. Empty: built from your profile's titles and locations.">
        <Textarea id="search-queries" rows={3} value={f.queries} onChange={set('queries')} maxLength={2000} aria-describedby="search-queries-m" />
      </Field>
      <Field id="search-sites" label="Sites (optional)" hint="One per line. Empty searches the whole web." after={<div className="@3xl/sf:hidden"><SiteSuggestions layout="chips" queries={f.queries} sites={f.sites} full={full} onAdd={add} /></div>}>
        <Textarea id="search-sites" rows={3} value={f.sites} onChange={set('sites')} maxLength={1000} placeholder="greenhouse.io" aria-describedby="search-sites-m" />
      </Field>
      <div className="grid gap-3.5 @md:grid-cols-2">
        <Field id="search-every" label="How often">
          <select id="search-every" value={f.every} onChange={set('every')} className="h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm">
            <option value="off">Off</option>
            {SEARCH_EVERY.map((h) => <option key={h} value={h}>{EVERY_LABEL[h]}</option>)}
          </select>
        </Field>
        <Field id="search-cap" label="Up to this many new jobs per run" hint="1 to 25. The rest wait for the next run." error={errs.cap}>
          <Input id="search-cap" type="number" min={1} max={25} value={f.cap} onChange={set('cap')} aria-invalid={!!errs.cap || undefined} aria-describedby="search-cap-m" />
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">Each run: about $0.70 to search, plus about $0.80 for each job it adds.</p>
      {confirm && search && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-lo-soft px-3 py-2 text-sm" onKeyDown={(e) => { if (e.key === 'Escape') keep(); }}>
          <span id="delete-search-question" className="min-w-0 flex-1 basis-48">Delete this search? Its run history goes too. Jobs it added stay.</span>
          <Button type="button" size="sm" variant="destructive" disabled={del.isPending} className="bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive dark:text-black dark:hover:bg-destructive/90" onClick={() => del.mutateAsync(search.id).then(onDeleted, () => undefined)}>Delete</Button>
          <Button type="button" size="sm" variant="outline" autoFocus aria-describedby="delete-search-question" onClick={keep}>Keep it</Button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {search && <Button ref={deleteRef} type="button" variant="ghost" className="text-destructive" onClick={() => setConfirm(true)}>Delete search</Button>}
        <span className="flex-1" />
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={save.isPending}>Save</Button>
      </div>
    </form>
    <aside aria-label="Where to look" className="hidden rounded-xl border bg-card p-3.5 @3xl/sf:block"><SiteSuggestions layout="panel" queries={f.queries} sites={f.sites} full={full} onAdd={add} /></aside>
    </div>
    </div>
  );
}
