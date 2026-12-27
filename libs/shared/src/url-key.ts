// Design section 4 "url_key". Positive matching only: anything unrecognised on LinkedIn is invalid.
const LI_JOBS = /^\/(?:comm\/)?jobs\//;
const LI_VIEW = /^\/(?:comm\/)?jobs\/view\/(?:[^/]*-)?(\d+)\/?$/;
const DROP_PARAM = /^(utm_.*|trk.*|ref|src|source|gh_src)$/i;

/** LinkedIn by hostname only: linkedin.com or a subdomain of it, with or without the DNS root dot (never e.g. evillinkedin.com). */
const isLinkedinHost = (hostname: string) => {
  const n = hostname.toLowerCase().replace(/\.$/, '');
  return n === 'linkedin.com' || n.endsWith('.linkedin.com');
};

/** An http(s) URL on a LinkedIn host; anything unparseable or of another scheme is not. */
export function isLinkedinUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return (u.protocol === 'http:' || u.protocol === 'https:') && isLinkedinHost(u.hostname);
  } catch {
    return false;
  }
}

const trimPath = (p: string) => p.replace(/\/+$/, '').replace(/\/(apply|application)$/, '').replace(/\/+$/, '');

/** The query as the key holds it: tracking parameters dropped, the rest sorted. Empty string when nothing is left. */
const keyQuery = (params: URLSearchParams) => {
  const q = new URLSearchParams();
  for (const [k, v] of params) if (!DROP_PARAM.test(k)) q.append(k, v);
  q.sort();
  return q.size ? `?${q}` : '';
};

export function urlKey(raw: string): { key: string; canonicalUrl: string } | { invalid: true } {
  const orig = raw.trim();
  let u: URL;
  try {
    u = new URL(orig);
  } catch {
    return { invalid: true };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { invalid: true };
  const host = u.host.toLowerCase().replace(/\.(:\d+)?$/, '$1').replace(/^www\./, '');

  if (isLinkedinHost(u.hostname)) {
    // On /jobs/view/<id> the path id is the job; currentJobId applies only when the path has none.
    const param = LI_JOBS.test(u.pathname) ? u.searchParams.get('currentJobId') : null;
    const id = LI_VIEW.exec(u.pathname)?.[1] ?? (param && /^\d+$/.test(param) ? param : null);
    return id ? { key: `linkedin:${id}`, canonicalUrl: `https://www.linkedin.com/jobs/view/${id}/` } : { invalid: true };
  }

  const path = trimPath(u.pathname);
  // A fragment that is a client-side route ("#/job/1", "#!/job/1") tells jobs apart on a hash-routed site; "#!/" is the same route as "#/".
  // Every other fragment ("#apply", "#top", "#:~:text=") is dropped. Case is kept, as in the path.
  let route = '';
  if (/^#!?\//.test(u.hash)) {
    const [rp, ...rq] = u.hash.replace(/^#!?/, '').split('?');
    const rpath = trimPath(rp);
    const rquery = keyQuery(new URLSearchParams(rq.join('?')));
    route = rpath || rquery ? `#${rpath}${rquery}` : '';
  }
  const rest = `${host}${path}${keyQuery(u.searchParams)}${route}`;
  return { key: rest, canonicalUrl: orig };
}

// Narrower than DROP_PARAM: `ref`, `src` and `source` are left on the link, because some sites use one as the job id and the stored
// link is the page that gets read (the key ignores them either way).
const STRIP_PARAM = /^(utm_.*|trk.*|gh_src)$/i;

/** The link as sent: tracking parameters (STRIP_PARAM) cut from its query, every other byte as typed. Not an http(s) URL -> unchanged. */
export function stripTracking(raw: string): string {
  const s = raw.trim();
  try {
    const { protocol } = new URL(s);
    if (protocol !== 'http:' && protocol !== 'https:') return raw;
  } catch {
    return raw;
  }
  const m = /^([^?#]*)\?([^#]*)(#.*)?$/.exec(s);
  if (!m) return s;
  const pairs = m[2].split('&');
  const keep = pairs.filter((pair) => {
    const name = pair.split('=')[0];
    let decoded = name;
    try {
      decoded = decodeURIComponent(name.replace(/\+/g, ' '));
    } catch {
      // a malformed escape is kept as written
    }
    return !STRIP_PARAM.test(decoded);
  });
  if (keep.length === pairs.length) return s; // nothing tracked: the link exactly as typed
  const query = keep.join('&');
  return `${m[1]}${query.replace(/&/g, '') ? `?${query}` : ''}${m[3] ?? ''}`;
}

/** The http(s) URL that leads an entry ("<url> (what the page shows)"), or undefined when none does. One leading "<" or "(" may wrap it;
 * punctuation that ends a sentence or closes a wrapper is not part of it ("https://acme.co.uk," is https://acme.co.uk), except a ")"
 * that closes a "(" inside the URL (https://en.wikipedia.org/wiki/Foo_(bar)). */
export function leadingUrl(entry: string): string | undefined {
  const url = /^[<(]?(https?:\/\/\S+)/i.exec(entry.trimStart())?.[1];
  if (!url) return undefined;
  // One pass from the end, so a long run of closing punctuation is cut in linear time.
  const open = url.split('(').length - 1;
  let close = url.split(')').length - 1;
  let end = url.length;
  for (; '.,;:!?)]>'.includes(url[end - 1]) && !(url[end - 1] === ')' && open >= close); end--) if (url[end - 1] === ')') close--;
  const cut = url.slice(0, end);
  return /^https?:\/\/./i.test(cut) ? cut : undefined;
}

const SITES: Record<string, string> = {
  'linkedin.com': 'LinkedIn', 'indeed.com': 'Indeed', 'glassdoor.com': 'Glassdoor', 'dice.com': 'Dice', 'wellfound.com': 'Wellfound',
  'ziprecruiter.com': 'ZipRecruiter', 'theladders.com': 'Ladders', 'greenhouse.io': 'Greenhouse', 'ashbyhq.com': 'Ashby', 'builtin.com': 'Built In', 'lever.co': 'Lever', 'remoteok.com': 'Remote OK',
};
/** The job site's name for the chain and the post comparison: a known site (its host or any subdomain) by brand, else the host without `www.`. */
export function siteName(url: string): string {
  let host: string;
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
  const known = Object.keys(SITES).find((k) => host === k || host.endsWith(`.${k}`));
  return known ? SITES[known] : host;
}
