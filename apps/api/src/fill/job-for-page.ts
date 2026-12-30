// Which stored job a form belongs to (design §4 "Job lookup"). Stored links are the user's; the page and frame addresses are hostile.
import { desc, eq } from 'drizzle-orm';
import { postingOf, POSTING_ID, urlKey, type Posting } from '@jh/shared';
import type { DbHandle } from '../db/db';
import { jobs } from '../db/schema';

const ID_PARAMS = { gh_jid: 'greenhouse', ashby_jid: 'ashby' } as const;

/** A typed job's link is '', which is no address. */
const parsed = (raw: string) => {
  try { return new URL(raw); } catch { return null; }
};
const site = (u: URL) => u.host.replace(/^www\./, '');
/** The one value of an id parameter, lower case; null when absent, repeated or not that vendor's id. */
const idParam = (u: URL, name: keyof typeof ID_PARAMS) => {
  const all = u.searchParams.getAll(name);
  return all.length === 1 && POSTING_ID[ID_PARAMS[name]].test(all[0]) ? all[0].toLowerCase() : null;
};

/** `job`: the form's job, by the page's exact key or by a posting's board and id. `maybe`: a job number alone (gh_jid / ashby_jid), which
 * any page can carry and many companies' pages share a host, so the user confirms it before anything of it is used. */
export function jobForPage(db: DbHandle['db'], { pageUrl, frameUrl }: { pageUrl: string; frameUrl?: string }): { job: number } | { maybe: number } | null {
  const k = urlKey(pageUrl); // refuses whatever is not an http(s) address
  if ('invalid' in k) return null;
  const page = new URL(pageUrl.trim());
  const byKey = () => {
    const row = db.select({ id: jobs.id }).from(jobs).where(eq(jobs.urlKey, k.key)).get();
    return row ? { job: row.id } : null;
  };
  // ponytail: parses every stored link, once per call (measured: see the b95 task 5a report). Upgrade: a stored posting column.
  let links: { id: number; url: string }[] | undefined;
  const all = () => (links ??= db.select({ id: jobs.id, url: jobs.url }).from(jobs).orderBy(desc(jobs.id)).all());
  const postings = () => all().map((r) => ({ ...r, posting: postingOf(r.url) }));
  const samePosting = (p: Posting | null) => {
    if (!p?.id) return null;
    const hit = postings().find(({ posting: s }) => s?.vendor === p.vendor && s.board === p.board && s.id === p.id);
    return hit ? { job: hit.id } : null;
  };

  // A form in a frame is the frame's job; the company page around it only counts when it is stored as it stands.
  if (frameUrl !== undefined) return samePosting(postingOf(frameUrl)) ?? byKey();

  const exact = byKey() ?? samePosting(postingOf(pageUrl));
  if (exact) return exact;

  const given = (Object.keys(ID_PARAMS) as (keyof typeof ID_PARAMS)[]).filter((name) => page.searchParams.has(name));
  if (given.length !== 1) return null;
  const [name] = given;
  const id = idParam(page, name);
  if (!id) return null;
  const only = (rows: { id: number }[]) => (rows.length === 1 ? { maybe: rows[0].id } : null);
  // The same site is the same host and port, `www.` aside: other subdomains (careers., jobs.) count as other sites on purpose.
  const onSite = all().filter((r) => {
    const u = parsed(r.url);
    return u && site(u) === site(page) && idParam(u, name) === id;
  });
  return only(onSite) ?? only(postings().filter(({ posting: s }) => s?.vendor === ID_PARAMS[name] && s.id === id));
}
