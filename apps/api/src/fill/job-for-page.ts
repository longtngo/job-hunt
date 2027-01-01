// Which stored job a form belongs to (design §4 "Job lookup"). Stored links are the user's; the page and frame addresses are hostile.
import { desc, eq } from 'drizzle-orm';
import { postingOf, POSTING_ID, urlKey, type Posting } from '@jh/shared';
import type { DbHandle } from '../db/db';
import { jobPosts, jobs } from '../db/schema';
import { foldsOf, rootOf } from '../jobs/duplicates';
import { knownPost } from '../jobs/job-posts';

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

/** `other`: the page is not that job's own link but another post of it, so the person can change or unlink it (backlog 69). */
export type PageJob = ({ job: number } | { maybe: number }) & { other?: true };
/** `job`: the form's job, by the page's exact key, by a posting's board and id, or as the person linked it. `maybe`: a link the AI found as another post of a job,
 * or a job number alone (gh_jid / ashby_jid), which any page can carry and many companies' pages share a host, so the user confirms it before
 * anything of it is used. */
export function jobForPage(handle: DbHandle, { pageUrl, frameUrl }: { pageUrl: string; frameUrl?: string }): PageJob | null {
  const k = urlKey(pageUrl); // refuses whatever is not an http(s) address
  if ('invalid' in k) return null;
  const page = new URL(pageUrl.trim());
  const { db } = handle;
  /** The job that the links of the jobs `ids` belong to (a copy's is its job's), from the first; asked first when only a copy the app found has them. */
  const stored = (ids: number[]): PageJob | null => {
    if (!ids.length) return null;
    const folds = foldsOf(handle);
    const root = rootOf(handle, ids[0]);
    if (ids.includes(root)) return { job: root };
    return ids.some((id) => folds.get(id)?.root === root && folds.get(id)!.said) ? { job: root, other: true } : { maybe: root, other: true };
  };
  const byKey = () => stored(db.select({ id: jobs.id }).from(jobs).where(eq(jobs.urlKey, k.key)).all().map((r) => r.id));
  // ponytail: parses every stored link, once per call (measured: see the b95 task 5a report). Upgrade: a stored posting column.
  let links: { id: number; url: string }[] | undefined;
  const all = () => (links ??= db.select({ id: jobs.id, url: jobs.url }).from(jobs).orderBy(desc(jobs.id)).all());
  const postings = () => all().map((r) => ({ ...r, posting: postingOf(r.url) }));
  const samePosting = (p: Posting | null) => {
    if (!p?.id) return null;
    return stored(postings().filter(({ posting: s }) => s?.vendor === p.vendor && s.board === p.board && s.id === p.id).map((r) => r.id));
  };

  // A page stored as another post of a job. One the AI found is a question, one the person linked is not.
  const postAt = (key: string, url: string): PageJob | null => {
    const hit = knownPost(db, key, { url });
    const root = hit && rootOf(handle, hit.owner);
    return !hit ? null : hit.linked ? { job: root!, other: true } : { maybe: root!, other: true };
  };
  const otherPost = (url: string) => {
    const at = urlKey(url), p = postingOf(url);
    const byLink = 'key' in at ? postAt(at.key, url) : null;
    if (!p?.id || (byLink && 'job' in byLink)) return byLink;
    let found = byLink;
    for (const s of db.select({ url: jobPosts.url, key: jobPosts.urlKey }).from(jobPosts).orderBy(desc(jobPosts.id)).all()) {
      const q = postingOf(s.url);
      const hit = q?.vendor === p.vendor && q.board === p.board && q.id === p.id ? postAt(s.key, url) : null;
      if (hit && 'job' in hit) return hit;
      found ??= hit;
    }
    return found;
  };
  /** The first answer that is no question, else the first question. */
  const first = (...asks: (() => PageJob | null)[]) => {
    let question: PageJob | null = null;
    for (const ask of asks) {
      const hit = ask();
      if (hit && 'job' in hit) return hit;
      question ??= hit;
    }
    return question;
  };

  // A form in a frame is the frame's job; the company page around it only counts when it is stored as it stands.
  // What the person linked the frame to comes before the page's own job, or a page could not be moved off it.
  const said = (at: PageJob | null) => (at && 'job' in at ? at : null);
  if (frameUrl !== undefined) return first(() => samePosting(postingOf(frameUrl)), () => said(otherPost(frameUrl)), byKey, () => otherPost(frameUrl), () => postAt(k.key, pageUrl));

  const exact = first(byKey, () => samePosting(postingOf(pageUrl)), () => otherPost(pageUrl));
  if (exact) return exact;

  const given = (Object.keys(ID_PARAMS) as (keyof typeof ID_PARAMS)[]).filter((name) => page.searchParams.has(name));
  if (given.length !== 1) return null;
  const [name] = given;
  const id = idParam(page, name);
  if (!id) return null;
  const only = (rows: { id: number }[]) => {
    const roots = [...new Set(rows.map((r) => rootOf(handle, r.id)))]; // a job and its copies are one
    return roots.length === 1 ? { maybe: roots[0] } : null;
  };
  // The same site is the same host and port, `www.` aside: other subdomains (careers., jobs.) count as other sites on purpose.
  const onSite = all().filter((r) => {
    const u = parsed(r.url);
    return u && site(u) === site(page) && idParam(u, name) === id;
  });
  return only(onSite) ?? only(postings().filter(({ posting: s }) => s?.vendor === ID_PARAMS[name] && s.id === id));
}
