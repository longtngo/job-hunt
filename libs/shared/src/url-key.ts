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

export function urlKey(raw: string): { key: string; canonicalUrl: string } | { invalid: true } {
  const orig = raw.trim();
  let u: URL;
  try {
    u = new URL(orig);
  } catch {
    return { invalid: true };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { invalid: true };
  const host = u.host.toLowerCase().replace(/^www\./, '');

  if (isLinkedinHost(u.hostname)) {
    const param = LI_JOBS.test(u.pathname) ? u.searchParams.get('currentJobId') : null;
    const id = (param && /^\d+$/.test(param) ? param : null) ?? LI_VIEW.exec(u.pathname)?.[1];
    return id ? { key: `linkedin:${id}`, canonicalUrl: `https://www.linkedin.com/jobs/view/${id}/` } : { invalid: true };
  }

  const path = u.pathname.replace(/\/+$/, '').replace(/\/(apply|application)$/, '').replace(/\/+$/, '');
  const q = new URLSearchParams();
  for (const [k, v] of u.searchParams) if (!DROP_PARAM.test(k)) q.append(k, v);
  q.sort();
  const rest = `${host}${path}${q.size ? `?${q}` : ''}`;
  return { key: rest, canonicalUrl: orig };
}
