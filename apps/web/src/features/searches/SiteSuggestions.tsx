import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useIntegrations, useProfile } from '@/api/hooks';
import { ANY_SEARCH, JOB_SITES, LABELS, addSites, inTab, siteAdded, suggestSites, type JobSite, type Tab } from './job-sites';

const TABS: [Tab, string][] = [['search', 'For this search'], ['company', 'Company pages'], ['remote', 'Remote'], ['startup', 'Startups'], ['tech', 'Tech'], ['other', 'Other']];
const MODE = { 'remote-only': 'remote only', 'remote-or-hybrid': 'remote or hybrid', any: 'any work mode' } as const;
const LI_NOTE = { ok: 'Reads through your signed-in LinkedIn', expired: 'LinkedIn login expired; log in again in Settings', none: 'Connect LinkedIn in Settings first' } as const;
const label = (key: keyof typeof LABELS) => LABELS[key];

interface Props { layout: 'panel' | 'chips'; queries: string; sites: string; full: boolean; onAdd: (domains: string[]) => void }

type Add = (domains: string[], from: HTMLElement) => void;

function Row({ site, sites, li, onAdd }: { site: JobSite; sites: string; li: keyof typeof LI_NOTE; onAdd: Add }) {
  const isLi = site.domain === 'linkedin.com';
  const note = isLi ? LI_NOTE[li] : site.note;
  return (
    <li className="flex items-start gap-2 py-1.5">
      <span aria-hidden className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-xs font-semibold">{site.name.slice(0, 2)}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{site.name}</span>
          {/* Company-page roots 404 or go to vendor marketing, so those domains are text only. */}
          {site.ats
            ? <span className="text-xs text-muted-foreground">{site.domain}</span>
            : <a href={`https://${site.domain}`} target="_blank" rel="noreferrer noopener" className="text-xs text-muted-foreground underline">{site.domain} <span aria-hidden="true">↗</span><span className="sr-only"> (opens in new tab)</span></a>}
        </div>
        <p className="text-xs text-muted-foreground">{site.why}</p>
        {note && <span className={`rounded px-1.5 py-0.5 text-xs ${isLi && li !== 'ok' ? 'bg-lo-soft text-lo' : 'bg-mid-soft text-mid'}`}>{note}</span>}
      </div>
      {siteAdded(sites, site.domain)
        ? <span className="shrink-0 text-xs text-hi">Added</span>
        : <Button type="button" variant="outline" size="sm" aria-label={`Add ${site.domain}`} data-add={site.domain} onClick={(e) => onAdd([site.domain], e.currentTarget)}>Add</Button>}
    </li>
  );
}

export function SiteSuggestions({ layout, queries, sites, full, onAdd }: Props) {
  const [tab, setTab] = useState<Tab>('search');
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
  const pending = useRef<{ expected: string; group: Element | null; order: string[] } | null>(null);
  const [said, setSaid] = useState({ text: '', n: 0 });
  // Add, then say what changed and hand focus on: the clicked control may vanish, so focus moves once Sites has the new text.
  const add: Add = (domains, from) => {
    const expected = addSites(sites, domains).sites;
    const added = domains.filter((d) => !siteAdded(sites, d) && siteAdded(expected, d));
    onAdd(domains);
    if (!added.length) return;
    setSaid((c) => ({ text: added.length === 1 ? `Added ${added[0]} to Sites.` : `Added ${added.length} sites to Sites.`, n: c.n + 1 }));
    const group = from.closest('[data-add-scope]') ?? root.current;
    const all = Array.from(group?.querySelectorAll<HTMLElement>('[data-add]') ?? []).map((b) => b.dataset.add!);
    pending.current = { expected, group, order: all.slice(all.indexOf(from.dataset.add ?? '') + 1) };
  };
  useEffect(() => {
    const p = pending.current;
    pending.current = null;
    if (!p || sites !== p.expected) return;
    // Look only inside the group the click came from (the chip row and the list share domains); a group that is gone has nothing left to offer.
    const nodes = p.group?.isConnected ? Array.from(p.group.querySelectorAll<HTMLElement>('[data-add]')) : [];
    const next = p.order.map((d) => nodes.find((n) => n.dataset.add === d)).find(Boolean);
    (next ?? document.getElementById('search-sites'))?.focus();
  }, [sites]);
  const rows = (list: readonly JobSite[]) => <ul className="divide-y">{list.map((s) => <Row key={s.domain} site={s} sites={sites} li={li} onAdd={add} />)}</ul>;
  const done = open.length === 0; // LinkedIn counts: its row still offers Add without a login

  const addAll = openAll.length >= 2 && (
    <Button type="button" variant="outline" size="sm" onClick={(e) => add(openAll.map((s) => s.domain), e.currentTarget)}>Add all {openAll.length}</Button>
  );
  const H = layout === 'chips' ? 'h3' : 'h4'; // the chips layout has no "Where to look" heading, so its groups sit directly under the page's h2
  const tabs = (
    <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} data-add-scope>
      <TabsList className="h-auto w-full flex-wrap justify-start group-data-horizontal/tabs:h-auto">
        {TABS.map(([t, label]) => <TabsTrigger key={t} value={t} className="h-7 flex-none">{label}</TabsTrigger>)}
      </TabsList>
      <TabsContent value="search">
        <div className="mt-2 flex items-center justify-between gap-2"><p className="text-sm text-muted-foreground">{reason}</p>{layout === 'chips' && addAll}</div>
        {layout === 'panel' && done && <p className="text-sm text-hi">✓ Every suggestion is in your Sites.</p>}
        {boards.length > 0 && <><H className="mt-2 text-xs font-semibold uppercase text-muted-foreground">Job boards for this search</H>{rows(boards)}</>}
        <H className="mt-2 text-xs font-semibold uppercase text-muted-foreground">Fits any search</H>
        {rows(ANY_SEARCH)}
      </TabsContent>
      {TABS.slice(1).map(([t]) => <TabsContent key={t} value={t}>{rows(JOB_SITES.filter((s) => inTab(s, t as Exclude<Tab, 'search'>)))}</TabsContent>)}
    </Tabs>
  );
  const status = <p role="status" className="sr-only"><span key={said.n}>{said.text}</span></p>;
  const fullMsg = full && <p role="alert" className="text-sm text-lo">Sites is full (1,000 characters). Remove a site to add another.</p>;

  if (layout === 'chips') {
    return (
      <div ref={root} className="space-y-2">
        {status}
        {fullMsg}
        {openAll.length === 0
          ? <p className="text-sm text-hi">✓ All suggested sites are in your list.</p>
          : (
            <div role="group" aria-label="Suggested sites" data-add-scope className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm text-muted-foreground">Suggested:</span>
              {openAll.map((s) => (
                <Button key={s.domain} type="button" variant="outline" size="sm" className="rounded-full border-dashed" aria-label={`Add ${s.name} (${s.domain})`} data-add={s.domain} onClick={(e) => add([s.domain], e.currentTarget)}>+ {s.name}</Button>
              ))}
            </div>
          )}
        <details><summary className="cursor-pointer text-sm text-muted-foreground">Why these, and all sites</summary>{tabs}</details>
      </div>
    );
  }
  return (
    <div ref={root} className="space-y-2">
      <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">Where to look</h3>{tab === 'search' && addAll}</div>
      {status}
      {fullMsg}
      {tabs}
    </div>
  );
}
