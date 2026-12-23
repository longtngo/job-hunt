import { Fragment, useEffect, useRef, useState } from 'react';
import { PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useIntegrations, useProfile } from '@/api/hooks';
import { cn } from '@/lib/utils';
import { ANY_SEARCH, JOB_SITES, LABELS, addSites, inTab, siteAdded, suggestSites, type JobSite, type Tab } from './job-sites';

const GROUPS: [Exclude<Tab, 'search'>, string][] = [['company', 'Company pages'], ['remote', 'Remote'], ['startup', 'Startups'], ['tech', 'Tech'], ['other', 'Other']];
const MODE = { 'remote-only': 'remote only', 'remote-or-hybrid': 'remote or hybrid', any: 'any work mode' } as const;
const LI_NOTE = { ok: 'Reads through your signed-in LinkedIn', expired: 'LinkedIn login expired; log in again in Settings', none: 'Connect LinkedIn in Settings first' } as const;
const label = (key: keyof typeof LABELS) => LABELS[key];

interface Props { compact: boolean; queries: string; sites: string; full: boolean; onAdd: (domains: string[]) => void }

type Add = (domains: string[], from: HTMLElement) => void;

function Row({ site, sites, li, onAdd, h }: { site: JobSite; sites: string; li: keyof typeof LI_NOTE; onAdd: Add; h: string }) {
  const isLi = site.domain === 'linkedin.com';
  const note = isLi ? LI_NOTE[li] : site.note;
  return (
    <li className="flex items-center gap-2 py-1.5">
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{site.name}</span>
          {/* Company-page roots 404 or go to vendor marketing, so those domains are text only. */}
          {site.ats
            ? <span className="text-xs text-muted-foreground">{site.domain}</span>
            : <a href={`https://${site.domain}`} target="_blank" rel="noreferrer noopener" className={cn('text-xs text-muted-foreground underline', h === 'h-11' && 'inline-block min-h-11 content-center')}>{site.domain} <span aria-hidden="true">↗</span><span className="sr-only"> (opens in new tab)</span></a>}
        </div>
        <p className="text-xs text-muted-foreground">{site.why}</p>
        {note && <span className={`rounded px-1.5 py-0.5 text-xs ${isLi && li !== 'ok' ? 'bg-lo-soft text-lo' : 'bg-mid-soft text-mid'}`}>{note}</span>}
      </div>
      {siteAdded(sites, site.domain)
        ? <span className="shrink-0 text-sm text-hi">Added</span>
        : <Button type="button" variant="outline" className={h} aria-label={`Add ${site.domain}`} data-add={site.domain} onClick={(e) => onAdd([site.domain], e.currentTarget)}>Add</Button>}
    </li>
  );
}

export function SiteSuggestions({ compact, queries, sites, full, onAdd }: Props) {
  const h = compact ? 'h-11' : 'h-9';
  const profile = useProfile().data?.preferences;
  const li = useIntegrations().data?.linkedin.login.state ?? 'none';
  const blank = queries.trim() === '';
  const titles = profile?.titles?.trim() ?? '';
  const locations = profile?.locations ?? [];
  const mode = profile?.workMode ?? 'any';
  const text = blank ? [titles, ...locations, mode === 'any' || (!titles && !locations.length) ? '' : 'remote'].join(' ') : queries;
  const { fields, regions, where, boards, missing } = suggestSites(text, locations);

  let reason: string;
  if (blank && !titles && !locations.length) reason = 'Add searches or profile titles to get suggestions for your field.';
  else if (blank) reason = `Your searches are empty, so these follow your profile: ${MODE[mode]}.`;
  else if (!fields.length && !regions.length) reason = 'Nothing in your searches points to a field, so these are general sites.';
  else {
    const names = missing.map(label).join(', ');
    let gap = '';
    if (missing.length && where) {
      gap = ` No ${names} board${missing.length > 1 ? 's' : ''} for ${label(where)} yet.`;
    } else if (missing.length) {
      // Without a searched region every board for a field is out of reach: ask for a country rather than name a region.
      gap = ` Add a country to see ${names} boards.`;
    }
    reason = `Picked for: ${[...fields, ...regions].map(label).join(', ')}.${gap}`;
  }

  // LinkedIn is offered in bulk only when its login works: otherwise a run skips it.
  const suggested = [...boards, ...ANY_SEARCH];
  const open = suggested.filter((s) => !siteAdded(sites, s.domain));
  const openAll = open.filter((s) => s.domain !== 'linkedin.com' || li === 'ok');
  const root = useRef<HTMLDivElement>(null);
  const pending = useRef<{ expected: string; order: HTMLElement[] } | null>(null);
  const [said, setSaid] = useState({ text: '', n: 0 });
  // Add, then say what changed and hand focus on: the clicked control may vanish, so focus moves once Sites has the new text.
  const add: Add = (domains, from) => {
    const expected = addSites(sites, domains).sites;
    const added = domains.filter((d) => !siteAdded(sites, d) && siteAdded(expected, d));
    onAdd(domains);
    if (!added.length) return;
    setSaid((c) => ({ text: added.length === 1 ? `Added ${added[0]} to Sites.` : `Added ${added.length} sites to Sites.`, n: c.n + 1 }));
    const group = from.closest('[data-add-scope]') ?? root.current;
    // The buttons themselves, not their domains: one domain can sit in two groups.
    const all = Array.from(group?.querySelectorAll<HTMLElement>('[data-add]') ?? []);
    pending.current = { expected, order: all.slice(all.indexOf(from) + 1) };
  };
  useEffect(() => {
    const p = pending.current;
    pending.current = null;
    if (!p || sites !== p.expected) return;
    // Only from the group the click came from (the chip row and the list share domains); what turned into "Added" has left the page.
    (p.order.find((el) => el.isConnected) ?? document.getElementById('search-sites'))?.focus();
  }, [sites]);
  const rows = (list: readonly JobSite[]) => <ul className="divide-y">{list.map((s) => <Row key={s.domain} site={s} sites={sites} li={li} onAdd={add} h={h} />)}</ul>;
  const group = 'mt-3 text-sm font-semibold';

  return (
    <div ref={root} className="space-y-2">
      <p role="status" className="sr-only"><span key={said.n}>{said.text}</span></p>
      {full && <p role="alert" className="text-sm text-lo">Sites is full (1,000 characters). Remove a site to add another.</p>}
      <p className="text-xs text-muted-foreground">{reason}</p>
      {openAll.length === 0
        ? <p className="text-sm text-hi">✓ All suggested sites are in your list.</p>
        : (
          <div role="group" aria-label="Suggested sites" data-add-scope className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted-foreground">Suggested:</span>
            {suggested.map((s) => (
              siteAdded(sites, s.domain) ? <span key={s.domain} className="text-sm break-all text-hi">{s.domain} added</span>
                : openAll.includes(s) && <Button key={s.domain} type="button" variant="outline" className={cn('h-auto max-w-full py-1 break-all whitespace-normal', h === 'h-11' ? 'min-h-11' : 'min-h-9')} aria-label={`Add ${s.name} (${s.domain})`} data-add={s.domain} onClick={(e) => add([s.domain], e.currentTarget)}><PlusIcon aria-hidden />{s.domain}</Button>
            ))}
            {openAll.length >= 2 && <Button type="button" variant="ghost" className={h} onClick={(e) => add(openAll.map((s) => s.domain), e.currentTarget)}>Add all {openAll.length}</Button>}
          </div>
        )}
      <details data-add-scope>
        <summary className={cn('cursor-pointer content-center text-sm', h)}>All sites, by group</summary>
        {boards.length > 0 && <><h3 className={group}>Job boards for this search</h3>{rows(boards)}</>}
        <h3 className={group}>Fits any search</h3>
        {rows(ANY_SEARCH)}
        {GROUPS.map(([t, name]) => <Fragment key={t}><h3 className={group}>{name}</h3>{rows(JOB_SITES.filter((s) => inTab(s, t)))}</Fragment>)}
      </details>
    </div>
  );
}
