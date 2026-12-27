import { urlKey } from './url-key';

// Job-link rules: the one list of "this URL points at a job posting", owned by the app and fetched by the
// extension (design: anti-goal - the extension never grows its own copy). The rules are URLPattern inputs,
// so they are JSON-serialisable and need no version field or custom wildcard syntax.
//
// Safety (invariant 5): URLPattern tokens backtrack. Measured in Node 26 on 1,000 hrefs of 2,048 chars:
// `/*-*-*-*/job/*` never finished inside 120 s, `/*/*/job` took 1.0 s, `/*/job/*` 5 ms. `isSafeRule` is
// therefore a whitelist grammar, and the worker drops any fetched rule that fails it or throws.
// ponytail: a grammar, not a parser. Upgrade path: if a site needs a shape the grammar rejects, add a rule
// id for it and widen the grammar with a measured fuzz arm, not by relaxing the checks.

/** One site's posting shape. `sample` and `nonSamples` stay server-side: the extension gets only `id` and `pattern`. */
export type JobLinkRule = { id: string; pattern: URLPatternInit; sample: string; nonSamples?: string[] };

/** A compiled rule: `host` is the hostname gate, `full` the whole pattern. */
export type CompiledRule = { id: string; host: URLPattern; full: URLPattern };

/** Hrefs longer than this are not matched at all (the content script's cap; invariant 5). */
export const MAX_HREF_CHARS = 2048;

/**
 * The list. Every rule sets `protocol: 'https'`; hosts are exact or `*.suffix` (never `*.*`, see the ruling
 * below). Verified against a live posting where marked; the rest are the site's documented shape.
 *
 * No any-host (`hostname: '*.*'`) company-careers rule is shipped. Measured 2026-12-15: `*.*` plus a job-shaped
 * path makes `https://evillinkedin.com/jobs/view/1` and `https://linkedin.com.evil.com/jobs/view/1` match - both
 * are negatives this design measured as correct - and `/careers/:slug` matches `https://stripe.com/careers/search`,
 * a listing page fetched the same day. A plus on a listing would have the app create a job for it. Company
 * own-site postings therefore get no plus; right-click and the drop button still send them.
 */
export const JOB_LINK_RULES: JobLinkRule[] = [
  // Verified live 2026-12-15 (LinkedIn guest search). `:slug` covers the whole "<words>-<id>" title.
  { id: 'linkedin-view', pattern: { protocol: 'https', hostname: 'www.linkedin.com', pathname: '/jobs/view/:slug' }, sample: 'https://www.linkedin.com/jobs/view/system-safety-engineer-at-american-honda-motor-company-inc-4484702068?position=1&refId=x', nonSamples: ['https://www.linkedin.com/in/someone', 'https://evillinkedin.com/jobs/view/1'] },
  { id: 'linkedin-view-apex', pattern: { protocol: 'https', hostname: 'linkedin.com', pathname: '/jobs/view/:slug' }, sample: 'https://linkedin.com/jobs/view/senior-engineer-at-acme-4087731266?trk=x' },
  // Logged-in search links the title as `/jobs/view/<id>/` (verified live 2026-12-19); `:slug` alone rejects the slash.
  { id: 'linkedin-view-slash', pattern: { protocol: 'https', hostname: 'www.linkedin.com', pathname: '/jobs/view/:slug/' }, sample: 'https://www.linkedin.com/jobs/view/4497567806/?trackingId=x&refId=y', nonSamples: ['https://www.linkedin.com/jobs/view/', 'https://www.linkedin.com/jobs/view//', 'https://evillinkedin.com/jobs/view/1/', 'https://www.linkedin.com/jobs/view/1/apply/'] },
  { id: 'linkedin-view-apex-slash', pattern: { protocol: 'https', hostname: 'linkedin.com', pathname: '/jobs/view/:slug/' }, sample: 'https://linkedin.com/jobs/view/4497567806/' },
  // Search-result links carry the posting in `currentJobId`; the pathname alone is a listing.
  { id: 'linkedin-search', pattern: { protocol: 'https', hostname: 'www.linkedin.com', pathname: '/jobs/search/*', search: '*currentJobId=*' }, sample: 'https://www.linkedin.com/jobs/search/?currentJobId=4087731266&keywords=engineer', nonSamples: ['https://www.linkedin.com/jobs/search/', 'https://www.linkedin.com/search/results/all/?currentJobId=1'] },
  { id: 'linkedin-search-results', pattern: { protocol: 'https', hostname: 'www.linkedin.com', pathname: '/jobs/search-results/*', search: '*currentJobId=*' }, sample: 'https://www.linkedin.com/jobs/search-results/?currentJobId=4087731266' },
  { id: 'linkedin-collections', pattern: { protocol: 'https', hostname: 'www.linkedin.com', pathname: '/jobs/collections/recommended/*', search: '*currentJobId=*' }, sample: 'https://www.linkedin.com/jobs/collections/recommended/?currentJobId=4087731266' },
  // `boards.greenhouse.io` is the older board host; `job-boards.greenhouse.io` is what new boards serve (verified live).
  { id: 'greenhouse', pattern: { protocol: 'https', hostname: 'boards.greenhouse.io', pathname: '/:board/jobs/:id' }, sample: 'https://boards.greenhouse.io/acme/jobs/1234567890', nonSamples: ['https://boards.greenhouse.io/acme'] },
  // `-slash` rules: a slash link opens the same job on these sites (measured live 2026-12-27). None for Built In (its
  // slash link is a 404), iCIMS (could not be measured), or Workday and Jobvite (their `*` already accepts the slash;
  // Workday refused automated reads, so its slash link was not opened).
  { id: 'greenhouse-slash', pattern: { protocol: 'https', hostname: 'boards.greenhouse.io', pathname: '/:board/jobs/:id/' }, sample: 'https://boards.greenhouse.io/acme/jobs/1234567890/', nonSamples: ['https://boards.greenhouse.io/acme/', 'https://boards.greenhouse.io/acme/jobs/', 'https://boards.greenhouse.io/acme/jobs/1234567890/apply/'] },
  { id: 'greenhouse-job-boards', pattern: { protocol: 'https', hostname: 'job-boards.greenhouse.io', pathname: '/:board/jobs/:id' }, sample: 'https://job-boards.greenhouse.io/anthropic/jobs/5456619008' },
  { id: 'greenhouse-job-boards-slash', pattern: { protocol: 'https', hostname: 'job-boards.greenhouse.io', pathname: '/:board/jobs/:id/' }, sample: 'https://job-boards.greenhouse.io/anthropic/jobs/5456619008/', nonSamples: ['https://job-boards.greenhouse.io/anthropic/', 'https://job-boards.greenhouse.io/anthropic/jobs/', 'https://job-boards.greenhouse.io/anthropic/jobs/5456619008/apply/'] },
  // Shapes from `atsPosting` in apps/api/src/jobs/jobs.service.ts, which ships today (drift test pins them).
  { id: 'lever', pattern: { protocol: 'https', hostname: 'jobs.lever.co', pathname: '/:board/:id' }, sample: 'https://jobs.lever.co/acme/abc123def456', nonSamples: ['https://jobs.lever.co/acme'] },
  { id: 'lever-slash', pattern: { protocol: 'https', hostname: 'jobs.lever.co', pathname: '/:board/:id/' }, sample: 'https://jobs.lever.co/acme/abc123def456/', nonSamples: ['https://jobs.lever.co/acme/', 'https://jobs.lever.co/acme/abc123def456/apply/'] },
  { id: 'ashby', pattern: { protocol: 'https', hostname: 'jobs.ashbyhq.com', pathname: '/:board/:id' }, sample: 'https://jobs.ashbyhq.com/acme/abc123def456' },
  { id: 'ashby-slash', pattern: { protocol: 'https', hostname: 'jobs.ashbyhq.com', pathname: '/:board/:id/' }, sample: 'https://jobs.ashbyhq.com/acme/abc123def456/', nonSamples: ['https://jobs.ashbyhq.com/acme/', 'https://jobs.ashbyhq.com/acme/abc123def456/application/'] },
  // Workday career sites are `<company>.myworkdayjobs.com`; the posting sits under a `/job/` segment. `*` crosses `/`,
  // so one token each side covers the locale and city segments (`/en-US/Careers/job/City/Title_JR123`).
  { id: 'workday', pattern: { protocol: 'https', hostname: '*.myworkdayjobs.com', pathname: '/*/job/*' }, sample: 'https://acme.myworkdayjobs.com/en-US/Careers/job/Austin_TX/Software-Engineer_JR12345', nonSamples: ['https://acme.myworkdayjobs.com/en-US/Careers'] },
  // Verified live 2026-12-15 (Dice search results, Built In jobs index).
  { id: 'dice', pattern: { protocol: 'https', hostname: 'www.dice.com', pathname: '/job-detail/:id' }, sample: 'https://www.dice.com/job-detail/593dca2c-0b3a-410d-af83-f7b54592a444', nonSamples: ['https://www.dice.com/jobs'] },
  { id: 'dice-slash', pattern: { protocol: 'https', hostname: 'www.dice.com', pathname: '/job-detail/:id/' }, sample: 'https://www.dice.com/job-detail/593dca2c-0b3a-410d-af83-f7b54592a444/', nonSamples: ['https://www.dice.com/job-detail/', 'https://www.dice.com/job-detail/593dca2c-0b3a-410d-af83-f7b54592a444/apply/'] },
  { id: 'builtin', pattern: { protocol: 'https', hostname: 'builtin.com', pathname: '/job/:slug/:id' }, sample: 'https://builtin.com/job/network-engineer-ii/13368958', nonSamples: ['https://builtin.com/jobs', 'https://builtin.com/job/network-engineer-ii/13368958/'] },
  // Each is host-specific, so a wrong shape means a missing plus, never a plus on the wrong site. iCIMS is the
  // documented shape, not verified live; the others have been seen live.
  { id: 'smartrecruiters', pattern: { protocol: 'https', hostname: 'jobs.smartrecruiters.com', pathname: '/:company/:id' }, sample: 'https://jobs.smartrecruiters.com/Acme/743999999999999-senior-engineer' },
  { id: 'smartrecruiters-slash', pattern: { protocol: 'https', hostname: 'jobs.smartrecruiters.com', pathname: '/:company/:id/' }, sample: 'https://jobs.smartrecruiters.com/Acme/743999999999999-senior-engineer/', nonSamples: ['https://jobs.smartrecruiters.com/Acme/', 'https://jobs.smartrecruiters.com/Acme/743999999999999-senior-engineer/apply/'] },
  // No Workable rule: its posting path `/<company>/j/<id>` needs two tokens with only a slash or one letter
  // between them, which `isSafeRule` rejects, and the one-token shapes either match nothing or every path on
  // `apply.workable.com`. Workable postings get no plus; right-click and the drop button still send them.
  { id: 'bamboohr', pattern: { protocol: 'https', hostname: '*.bamboohr.com', pathname: '/careers/:id' }, sample: 'https://acme.bamboohr.com/careers/123' },
  { id: 'bamboohr-slash', pattern: { protocol: 'https', hostname: '*.bamboohr.com', pathname: '/careers/:id/' }, sample: 'https://acme.bamboohr.com/careers/123/', nonSamples: ['https://acme.bamboohr.com/careers/', 'https://acme.bamboohr.com/careers/123/apply/'] },
  { id: 'icims', pattern: { protocol: 'https', hostname: '*.icims.com', pathname: '/jobs/:id/job' }, sample: 'https://careers-acme.icims.com/jobs/12345/job' },
  { id: 'jobvite', pattern: { protocol: 'https', hostname: 'jobs.jobvite.com', pathname: '/*/job/*' }, sample: 'https://jobs.jobvite.com/acme/job/abc123' },
];

const FORBIDDEN = /[(){}+?]/;
const WORD_RUN = /[A-Za-z0-9]{2,}/;
const COMPONENTS = ['protocol', 'username', 'password', 'hostname', 'port', 'pathname', 'search', 'hash'] as const;

type Scanned = { lits: string[]; toks: string[]; seg: number[] };

/** Splits a component into literal runs, tokens (`*` or `:name`) and the path segment each token sits in.
 * `null` when a forbidden character is present, a `:` names nothing, or two tokens touch (`:a*`, `**`, `:a:b`). */
function scan(component: string): Scanned | null {
  if (FORBIDDEN.test(component)) return null;
  const lits: string[] = [];
  const toks: string[] = [];
  const seg: number[] = [];
  let lit = '';
  let segment = 0;
  let i = 0;
  while (i < component.length) {
    const c = component[i];
    if (c === '/') {
      segment++;
      lit += c;
      i++;
    } else if (c === '*') {
      lits.push(lit);
      toks.push('*');
      seg.push(segment);
      lit = '';
      i++;
    } else if (c === ':') {
      const m = /^:([A-Za-z0-9_]+)/.exec(component.slice(i));
      if (!m) return null; // a bare ':' is not a token
      lits.push(lit);
      toks.push(m[0]);
      seg.push(segment);
      lit = '';
      i += m[0].length;
    } else {
      lit += c;
      i++;
    }
  }
  lits.push(lit);
  for (let k = 1; k < toks.length; k++) if (lits[k] === '') return null; // lits[k] is the text between tokens k-1 and k
  return { lits, toks, seg };
}

/** Hostnames are literal, `*.*`, or `*.<literal>`. `*.*` is the one two-token form allowed, and only here. */
function safeHostname(h: string): boolean {
  return h === '*.*' || /^\*\.[A-Za-z0-9.-]+$/.test(h) || /^[A-Za-z0-9.-]+$/.test(h);
}

/**
 * Whether a rule may be compiled and matched. A whitelist: literal text plus bare `*` and `:name` tokens, at
 * most two tokens per component, two tokens only with a literal of at least two word characters between them
 * or as two `:name` path segments, no any-host rule with more than one path token, no repeated token name, and
 * no regexp group. Everything unrecognised falls to the safe side (false).
 */
export function isSafeRule(p: URLPatternInit): boolean {
  if (typeof p !== 'object' || p === null) return false;
  const names: string[] = [];
  for (const key of COMPONENTS) {
    const value = p[key];
    if (value === undefined) continue;
    if (typeof value !== 'string') return false;
    if (key === 'hostname') {
      if (!safeHostname(value)) return false;
      continue;
    }
    if (key !== 'pathname' && key !== 'search') {
      if (/[*:]/.test(value)) return false; // tokens are only meaningful in a path or a query
      continue;
    }
    const scanned = scan(value);
    if (!scanned) return false;
    if (scanned.toks.length > 2) return false;
    if (scanned.toks.length === 2) {
      const namePair = scanned.toks[0][0] === ':' && scanned.toks[1][0] === ':';
      const ownSegments = key === 'pathname' && scanned.seg[0] !== scanned.seg[1];
      if (!WORD_RUN.test(scanned.lits[1]) && !(namePair && ownSegments)) return false;
    }
    for (const tok of scanned.toks) if (tok[0] === ':') names.push(tok.slice(1));
  }
  if (new Set(names).size !== names.length) return false; // duplicate names throw in new URLPattern
  if (p.hostname === '*.*' && (scan(p.pathname ?? '')?.toks.length ?? 0) > 1) return false;
  try {
    return new URLPattern(p).hasRegExpGroups === false;
  } catch {
    return false;
  }
}

/** Compiles what the app serves, dropping anything that is not an object, is unsafe, or throws. */
export function compileRules(rules: unknown): CompiledRule[] {
  if (!Array.isArray(rules)) return [];
  const out: CompiledRule[] = [];
  for (const entry of rules) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { id, pattern } = entry as { id?: unknown; pattern?: unknown };
    if (typeof pattern !== 'object' || pattern === null) continue;
    if (!isSafeRule(pattern as URLPatternInit)) continue;
    try {
      const init = pattern as URLPatternInit;
      out.push({ id: typeof id === 'string' ? id : '', host: new URLPattern({ protocol: init.protocol, hostname: init.hostname }), full: new URLPattern(init) });
    } catch {
      continue;
    }
  }
  return out;
}

/**
 * The matcher the content script runs per href. A host gate first: the rules whose hostname matches
 * `https://<hostname>/` are cached per hostname, so only those run per href (measured: first scan of 5,000
 * links 465 -> 134 ms at 4x CPU throttle, identical matches). Hrefs over `MAX_HREF_CHARS` and non-strings
 * are false before any pattern runs. A URL a rule matches still needs `urlKey` to accept it (the app rejects e.g. a
 * LinkedIn link with no job id), so no plus appears on a link that sending would fail.
 */
export function makeMatcher(compiled: CompiledRule[]): (href: string) => boolean {
  const byHost = new Map<string, CompiledRule[]>();
  return (href: string) => {
    if (typeof href !== 'string' || href.length > MAX_HREF_CHARS) return false;
    let hostname: string;
    try {
      hostname = new URL(href).hostname;
    } catch {
      return false;
    }
    let rules = byHost.get(hostname);
    if (!rules) {
      rules = compiled.filter((r) => r.host.test(`https://${hostname}/`));
      byHost.set(hostname, rules);
    }
    // A plus only where the server would accept the URL: urlKey runs after a rule matched, so non-matching links cost nothing extra.
    return rules.some((r) => r.full.test(href)) && 'key' in urlKey(href);
  };
}